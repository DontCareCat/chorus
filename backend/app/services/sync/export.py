"""This server's state document for one Chorus account, built from the database (nothing is written)."""
import json

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import AppSetting, DictionaryEntry, Game, Lyrics, LyricsSource, Playlist, PlaylistSong, Song, SongSource, SyncTombstone, User, UserTheme
from app.services.sync.hlc import EPOCH, LEGACY_DELETION
from app.services.sync.model import PROFILE_FIELDS, PROFILE_KEY, REVIEW_FIELDS, SYNCED_SETTINGS, iso, new_state, song_key, theme_key
from app.services.sync.track import account_device_id, word_key


def stamp_of(value: str | None) -> str:
    return value or EPOCH


def song_records(session: Session) -> tuple[dict, dict]:
    """(songs by key, the song of each id's key). Hidden songs are not records: their tombstone says so."""
    records: dict = {}
    keys: dict[int, str] = {}
    for s in session.scalars(select(Song).order_by(Song.id)):
        keys[s.id] = key = song_key(s.content_hash)
        if s.removed:
            continue
        records[key] = {
            "updated_at": stamp_of(s.sync_updated_at), "kind": "youtube" if s.source == SongSource.youtube else "file",
            "title": s.title, "artist": s.artist, "album": s.album, "language": s.language, "language_source": s.language_source,
            "lyrics_offset": s.lyrics_offset, "duration": s.duration, "youtube_channel": s.youtube_channel, "file_name": s.file_name,
        }
    return records, keys


def lyrics_choice(rows: list[Lyrics]) -> Lyrics:
    """The lyrics a song has settled on: the newest choice. (A choice whose lines have not been fetched yet is not active, but it is the newest.)"""
    return max(rows, key=lambda r: (stamp_of(r.sync_updated_at), r.id))


def lyrics_record(row: Lyrics, with_lines: bool = False) -> dict:
    rec = {"updated_at": stamp_of(row.sync_updated_at), "source": row.source.value, "external_id": row.external_id, "is_synced": row.is_synced}
    if with_lines or row.source != LyricsSource.lrclib:  # an LRCLIB choice travels as its id; the other device fetches the lines (uploaded and hand-made lyrics have nowhere else to come from)
        rec["lines"] = [[l.start_time, l.end_time, l.text] for l in row.lines]
    return rec


def build_records(session: Session, user: User, with_lines: bool = False) -> tuple[dict, dict]:
    """(records, tombstones) of the person's data and the shared library. `with_lines`: LRCLIB lyrics carry their lines too (a backup must stand alone)."""
    songs, keys = song_records(session)
    out: dict = {"songs": songs, "lyrics": {}, "timing": {}, "games": {}, "dictionary": {}, "playlists": {}, "themes": {}, "settings": {}, "profile": {}}

    by_song: dict[int, list[Lyrics]] = {}
    for row in session.scalars(select(Lyrics).order_by(Lyrics.id)):
        by_song.setdefault(row.song_id, []).append(row)
    for song_id, rows in by_song.items():
        if keys[song_id] in songs:
            out["lyrics"][keys[song_id]] = lyrics_record(lyrics_choice(rows), with_lines)
    for s in session.scalars(select(Song).where(Song.removed.is_(False), Song.sync_timing_at.is_not(None) | Song.lyrics_times_edited.is_not(None))):
        out["timing"][keys[s.id]] = {"updated_at": stamp_of(s.sync_timing_at), "times": json.loads(s.lyrics_times_edited) if s.lyrics_times_edited else None}

    for g in session.scalars(select(Game).where(Game.user_id == user.id, Game.finished_at.is_not(None)).order_by(Game.id)):
        if g.song_id in keys:
            out["games"][g.public_id] = {
                "song_key": keys[g.song_id], "language": g.language, "difficulty": g.difficulty, "mode": g.mode, "question_version": g.question_version,
                "started_at": iso(g.started_at), "finished_at": iso(g.finished_at), "score": g.score, "correct_count": g.correct_count,
                "streak": g.streak, "multiplier": g.multiplier, "best_multiplier": g.best_multiplier,
            }

    for e in session.scalars(select(DictionaryEntry).where(DictionaryEntry.user_id == user.id).order_by(DictionaryEntry.id)):
        out["dictionary"][word_key(e.language, e.word)] = {
            "updated_at": stamp_of(e.sync_updated_at), "language": e.language, "word": e.word, "surface": e.surface, "lemma": e.lemma,
            "article": e.article, "translation": e.translation, "translation_language": e.translation_language, "pos": e.pos, "zipf": e.zipf,
            "source": e.source, "meaning_edited": e.meaning_edited, "suspended": e.suspended, "added_at": iso(e.added_at),
            "examples": [
                {"song_key": keys.get(x.song_id), "sentence": x.sentence, "translation": x.translation, "audio_start": x.audio_start, "audio_end": x.audio_end}
                for x in e.examples
            ],
            "review": {f: iso(getattr(e, f)) if f.endswith("_at") else getattr(e, f) for f in REVIEW_FIELDS},
        }

    members: dict[int, list[str]] = {}
    for ps in session.scalars(select(PlaylistSong).order_by(PlaylistSong.playlist_id, PlaylistSong.position)):
        if ps.song_id in keys:
            members.setdefault(ps.playlist_id, []).append(keys[ps.song_id])
    for p in session.scalars(select(Playlist).where(Playlist.user_id == user.id).order_by(Playlist.id)):
        out["playlists"][p.name.lower()] = {"updated_at": stamp_of(p.sync_updated_at), "name": p.name, "songs": members.get(p.id, [])}

    for th in session.scalars(select(UserTheme).where(UserTheme.user_id == user.id).order_by(UserTheme.id)):
        out["themes"][theme_key(th.uuid)] = {"updated_at": stamp_of(th.sync_updated_at), "name": th.name, "base": th.base, "created_at": iso(th.created_at), **json.loads(th.data)}

    for row in session.scalars(select(AppSetting).where(AppSetting.key.in_(SYNCED_SETTINGS))):
        out["settings"][row.key] = {"updated_at": stamp_of(row.sync_updated_at), "value": json.loads(row.value)}

    out["profile"][PROFILE_KEY] = {"updated_at": stamp_of(user.sync_updated_at), **{f: getattr(user, f) for f in PROFILE_FIELDS}}

    tombstones: dict = {"songs": {}, "dictionary": {}, "playlists": {}, "themes": {}}
    for s in session.scalars(select(Song).where(Song.removed.is_(True))):  # hidden before sync existed: no tombstone was written then, the deletion is still a deletion
        tombstones["songs"][song_key(s.content_hash)] = LEGACY_DELETION
    for t in session.scalars(select(SyncTombstone).where((SyncTombstone.user_id == user.id) | SyncTombstone.user_id.is_(None))):
        tombstones[t.entity][t.sync_key] = t.deleted_at
    return out, tombstones


def build_state(session: Session, user: User, device_name: str = "", account: dict | None = None) -> dict:
    state = new_state(account_device_id(session, user), device_name, account)
    state["records"], state["tombstones"] = build_records(session, user)
    return state
