"""Apply a merged state (merge.merge_states) to the database: what differs from what is here is inserted, updated or deleted.

Records are compared by their clock stamp (a dictionary word also by its review), so applying the same state twice does nothing the second time.
A song that is not here becomes a "cloud" song: its facts, lyrics choice and games are all here, the audio is not (`available` is False)
until the file arrives (register_song takes it over when the same file is added, the audio sync of a later step puts it in place).
"""
import json
from dataclasses import dataclass, field

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.db.models import (
    AppSetting, DictionaryEntry, DictionaryExample, Game, LyricLine, Lyrics, LyricsSource, LyricsStatus, Playlist, PlaylistSong, Song, SongSource,
    SyncTombstone, User,
)
from app.db.models.types import utcnow
from app.services.sync.export import build_records, lyrics_choice, stamp_of
from app.services.sync.hlc import EPOCH
from app.services.sync.model import PROFILE_FIELDS, PROFILE_KEY, REVIEW_FIELDS, content_hash_of, iso, parse_iso, song_key
from app.services.sync.track import clock, word_key


@dataclass
class ApplyResult:
    songs_added: int = 0
    songs_updated: int = 0
    songs_hidden: int = 0
    words: int = 0
    playlists: int = 0
    games: int = 0
    settings: int = 0
    lyrics_to_fetch: list[int] = field(default_factory=list)  # ids of LRCLIB lyrics rows that are chosen but have no lines yet
    games_waiting: int = 0  # games whose song has no lyrics here yet: they come with a later round


def _songs_by_key(session: Session) -> dict[str, Song]:
    return {song_key(s.content_hash): s for s in session.scalars(select(Song))}


def _new_song(key: str, rec: dict) -> Song:
    common = dict(
        title=rec.get("title") or key, artist=rec.get("artist") or "", album=rec.get("album"), duration=rec.get("duration") or 0.0,
        language=rec.get("language") or "de", language_source=rec.get("language_source") or "default", lyrics_offset=rec.get("lyrics_offset") or 0.0,
        content_hash=content_hash_of(key), lyrics_status=LyricsStatus.pending, has_cover=False,
    )
    if rec.get("kind") == "youtube":
        return Song(**common, source=SongSource.youtube, youtube_id=key.removeprefix("youtube:"), youtube_channel=rec.get("youtube_channel"), available=True, cover_source="youtube")
    return Song(**common, source=SongSource.cloud, file_name=rec.get("file_name"), available=False)


def _apply_songs(session: Session, merged: dict, songs: dict[str, Song], res: ApplyResult) -> None:
    for key, rec in merged["records"]["songs"].items():
        song = songs.get(key)
        if song is None:
            song = _new_song(key, rec)
            song.sync_updated_at = rec["updated_at"]
            session.add(song)
            songs[key] = song
            res.songs_added += 1
            continue
        if song.removed:  # changed after it was removed: it is back
            song.removed = False
        if stamp_of(song.sync_updated_at) == rec["updated_at"]:
            continue
        song.title, song.artist, song.album = rec["title"], rec["artist"], rec["album"]
        song.language, song.language_source, song.lyrics_offset = rec["language"], rec["language_source"], rec["lyrics_offset"]
        if song.source == SongSource.youtube and song.duration <= 0:
            song.duration = rec.get("duration") or 0.0
        song.sync_updated_at = rec["updated_at"]
        res.songs_updated += 1
    for key in merged["tombstones"]["songs"]:
        song = songs.get(key)
        if song is not None and not song.removed:
            song.removed = True  # hidden, as a removed library song is: files, games and words are never deleted by another device
            res.songs_hidden += 1


def _apply_lyrics(session: Session, merged: dict, songs: dict[str, Song], res: ApplyResult) -> None:
    session.flush()
    for key, rec in merged["records"]["lyrics"].items():
        song = songs.get(key)
        if song is None:
            continue
        rows = list(session.scalars(select(Lyrics).where(Lyrics.song_id == song.id).order_by(Lyrics.id)))
        if rows and stamp_of(lyrics_choice(rows).sync_updated_at) == rec["updated_at"]:
            continue
        row = next((r for r in rows if rec["source"] == "lrclib" and r.source == LyricsSource.lrclib and r.external_id == rec["external_id"]), None)  # the same LRCLIB entry was chosen before: its lines are here (or still to fetch)
        if row is None:
            row = Lyrics(song=song, source=LyricsSource(rec["source"]), external_id=rec["external_id"], is_synced=rec["is_synced"], is_active=False)
            if "lines" in rec:
                row.lines = [LyricLine(sequence=i, start_time=s, end_time=e, text=t) for i, (s, e, t) in enumerate(rec["lines"])]
            session.add(row)
        row.sync_updated_at = rec["updated_at"]
        if row.lines:  # the choice can be played: it takes over from the lyrics before it
            for r in rows:
                r.is_active = False
            row.is_active = True
            song.lyrics_status = LyricsStatus.found
        else:
            session.flush()
            res.lyrics_to_fetch.append(row.id)


def _apply_timing(merged: dict, songs: dict[str, Song]) -> None:
    for key, rec in merged["records"]["timing"].items():
        song = songs.get(key)
        if song is None or stamp_of(song.sync_timing_at) == rec["updated_at"]:
            continue
        song.lyrics_times_edited = json.dumps(rec["times"]) if rec["times"] is not None else None
        song.lyrics_times_edited_at = utcnow() if rec["times"] is not None else None
        song.sync_timing_at = rec["updated_at"]


def _set_review(entry: DictionaryEntry, review: dict) -> None:
    for f in REVIEW_FIELDS:
        value = review.get(f)
        setattr(entry, f, parse_iso(value) if f.endswith("_at") else (value or 0 if f in ("interval_seconds", "reps", "lapses") else value))


def _apply_dictionary(session: Session, user: User, merged: dict, songs: dict[str, Song], res: ApplyResult) -> None:
    mine = {word_key(e.language, e.word): e for e in session.scalars(select(DictionaryEntry).where(DictionaryEntry.user_id == user.id))}
    for key, rec in merged["records"]["dictionary"].items():
        entry = mine.get(key)
        changed = False
        if entry is None:
            entry = DictionaryEntry(user_id=user.id, language=rec["language"], word=rec["word"], surface=rec["surface"], enrich_status="done" if rec.get("translation") else "pending")
            session.add(entry)
            mine[key] = entry
            changed = True
        if changed or stamp_of(entry.sync_updated_at) != rec["updated_at"]:
            for f in ("surface", "lemma", "article", "translation", "translation_language", "pos", "zipf", "source", "meaning_edited", "suspended"):
                setattr(entry, f, rec.get(f))
            entry.added_at = parse_iso(rec.get("added_at")) or utcnow()
            entry.examples = [
                DictionaryExample(song_id=songs[x["song_key"]].id if x["song_key"] else None, sentence=x["sentence"], translation=x.get("translation"), audio_start=x.get("audio_start"), audio_end=x.get("audio_end"))
                for x in rec.get("examples", []) if not x["song_key"] or x["song_key"] in songs
            ]
            entry.sync_updated_at = rec["updated_at"]
            changed = True
        if rec.get("review") is not None and (changed or _review_of(entry) != rec["review"]):
            _set_review(entry, rec["review"])
            changed = True
        if changed:
            res.words += 1
    for key in merged["tombstones"]["dictionary"]:
        if key in mine and key not in merged["records"]["dictionary"]:
            session.delete(mine[key])
            res.words += 1


def _review_of(entry: DictionaryEntry) -> dict:
    return {f: iso(getattr(entry, f)) if f.endswith("_at") else getattr(entry, f) for f in REVIEW_FIELDS}


def _apply_playlists(session: Session, user: User, merged: dict, songs: dict[str, Song], res: ApplyResult) -> None:
    mine = {p.name.lower(): p for p in session.scalars(select(Playlist).where(Playlist.user_id == user.id))}
    for key, rec in merged["records"]["playlists"].items():
        p = mine.get(key)
        if p is not None and stamp_of(p.sync_updated_at) == rec["updated_at"]:
            continue
        if p is None:
            p = Playlist(user_id=user.id, name=rec["name"])
            session.add(p)
            mine[key] = p
        p.name, p.updated_at, p.sync_updated_at = rec["name"], utcnow(), rec["updated_at"]
        session.flush()
        session.execute(delete(PlaylistSong).where(PlaylistSong.playlist_id == p.id))
        position = 0
        for sk in rec["songs"]:
            if sk in songs:
                session.add(PlaylistSong(playlist_id=p.id, song_id=songs[sk].id, position=position))
                position += 1
        res.playlists += 1
    for key in merged["tombstones"]["playlists"]:
        if key in mine and key not in merged["records"]["playlists"]:
            p = mine[key]
            session.execute(delete(PlaylistSong).where(PlaylistSong.playlist_id == p.id))
            session.delete(p)
            res.playlists += 1


def _apply_games(session: Session, user: User, merged: dict, songs: dict[str, Song], res: ApplyResult) -> None:
    have = set(session.scalars(select(Game.public_id).where(Game.user_id == user.id)))
    for pid, rec in merged["records"]["games"].items():
        if pid in have:
            continue
        song = songs.get(rec["song_key"])
        lyrics = None
        if song is not None:
            rows = list(session.scalars(select(Lyrics).where(Lyrics.song_id == song.id).order_by(Lyrics.is_active.desc(), Lyrics.id.desc())))
            lyrics = rows[0] if rows else None
        if song is None or lyrics is None:  # a game needs its song's lyrics row: it comes with a later round, when the lyrics have arrived
            res.games_waiting += 1
            continue
        session.add(Game(
            public_id=pid, user_id=user.id, song_id=song.id, lyrics_id=lyrics.id, language=rec["language"], difficulty=rec["difficulty"], mode=rec["mode"],
            question_version=rec.get("question_version", 1), started_at=parse_iso(rec["started_at"]), finished_at=parse_iso(rec["finished_at"]), score=rec["score"],
            correct_count=rec["correct_count"], streak=rec["streak"], multiplier=rec["multiplier"], best_multiplier=rec["best_multiplier"],
        ))
        res.games += 1


def _apply_settings(session: Session, merged: dict, res: ApplyResult) -> None:
    for key, rec in merged["records"]["settings"].items():
        row = session.get(AppSetting, key)
        if row is not None and stamp_of(row.sync_updated_at) == rec["updated_at"]:
            continue
        if row is None:
            row = AppSetting(key=key, value="")
            session.add(row)
        row.value, row.sync_updated_at = json.dumps(rec["value"]), rec["updated_at"]
        res.settings += 1


def _apply_tombstones(session: Session, user: User, merged: dict) -> None:
    """Make the tombstone rows what the merge says: add the new ones, raise the older ones, drop the ones a later edit outweighed."""
    wanted = {(e, k): at for e, keys in merged["tombstones"].items() for k, at in keys.items()}
    for row in session.scalars(select(SyncTombstone).where((SyncTombstone.user_id == user.id) | SyncTombstone.user_id.is_(None))):
        at = wanted.pop((row.entity, row.sync_key), None)
        if at is None:
            session.delete(row)
        else:
            row.deleted_at = at
    for (entity, key), at in wanted.items():
        session.add(SyncTombstone(entity=entity, sync_key=key, user_id=None if entity == "songs" else user.id, deleted_at=at))


def apply_state(session: Session, user: User, merged: dict) -> ApplyResult:
    """Bring the database in line with `merged`. Commits."""
    res = ApplyResult()
    session.info["sync_no_track"] = True  # the stamps come from the merged records, not from this device's clock
    try:
        stamps = [r["updated_at"] for recs in merged["records"].values() for r in recs.values() if isinstance(r, dict) and "updated_at" in r]
        stamps += [at for keys in merged["tombstones"].values() for at in keys.values()]
        hlc = clock(session)
        for st in stamps:
            hlc.observe(st)  # whatever this device writes next is later than everything it has merged
        songs = _songs_by_key(session)
        _apply_songs(session, merged, songs, res)
        session.flush()
        _apply_lyrics(session, merged, songs, res)
        _apply_timing(merged, songs)
        _apply_dictionary(session, user, merged, songs, res)
        _apply_playlists(session, user, merged, songs, res)
        _apply_games(session, user, merged, songs, res)
        _apply_settings(session, merged, res)
        profile = merged["records"]["profile"].get(PROFILE_KEY)
        if profile is not None and stamp_of(user.sync_updated_at) != profile["updated_at"]:
            for f in PROFILE_FIELDS:
                setattr(user, f, profile[f])
            user.sync_updated_at = profile["updated_at"]
        _apply_tombstones(session, user, merged)
        session.commit()
    finally:
        session.info.pop("sync_no_track", None)
    return res


def pending_state_differs(session: Session, user: User, merged: dict) -> bool:
    """Does the merge change anything here (compared with what this database would export)? A cheap check for the sync runner."""
    records, tombstones = build_records(session, user)
    return records != merged["records"] or tombstones != merged["tombstones"]
