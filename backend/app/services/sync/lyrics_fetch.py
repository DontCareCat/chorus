"""LRCLIB lyrics that another device chose arrive as an id; here the lines are fetched (apply_state names the rows in `lyrics_to_fetch`)."""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import LyricLine, Lyrics, LyricsSource, LyricsStatus, Song, SongSource
from app.services.lyrics.cache import CachedLrclib
from app.services.lyrics.lrc import parse_lyrics_text
from app.services.lyrics.lrclib import LrclibClient, LrclibUnavailable
from app.services.lyrics.normalizer import normalize
from app.services.settings import load_settings
from app.services.sync.hlc import EPOCH
from app.services.sync.model import song_key
from app.services.sync.schema import problem


def _is_choice(session: Session, row: Lyrics) -> bool:
    """Is this the lyrics the song has settled on (the newest choice)? An older placeholder (a choice that has since been replaced) is never fetched or switched on."""
    from app.services.sync.export import lyrics_choice

    return lyrics_choice(list(session.scalars(select(Lyrics).where(Lyrics.song_id == row.song_id)))).id == row.id


def pending_ids(session: Session) -> list[int]:
    """LRCLIB lyrics that were chosen (here or on another device) but have no lines yet: only the song's current choice counts."""
    return [r.id for r in session.scalars(select(Lyrics).where(Lyrics.source == LyricsSource.lrclib)) if not r.lines and _is_choice(session, r)]


def awaiting_sync(session: Session, song: Song) -> bool:
    """Are this song's lyrics to come from sync? Then nothing is looked up for it in the background: a song whose file is only on another device, or one
    whose lyrics were chosen there and have not been fetched yet."""
    if song.source == SongSource.cloud:
        return True
    rows = list(session.scalars(select(Lyrics).where(Lyrics.song_id == song.id)))
    if not rows:
        return False
    from app.services.sync.export import lyrics_choice

    choice = lyrics_choice(rows)
    return choice.source == LyricsSource.lrclib and (choice.external_id or "").isdigit() and not choice.lines and choice.sync_updated_at is not None


def fill_from_backup(session: Session, doc: dict, ids: list[int]) -> int:
    """The lines of chosen LRCLIB lyrics out of a backup document (it holds them all): matched by the song's sync key and the LRCLIB id, never by row id."""
    have = {(r.get("sync_key"), r.get("external_id")): r for r in (doc.get("tables") or {}).get("lyrics", []) if isinstance(r, dict) and r.get("source") == "lrclib" and r.get("lines")}
    done = 0
    session.info["sync_no_track"] = True  # the choice keeps the stamp it arrived with
    try:
        for lyrics_id in ids:
            row = session.get(Lyrics, lyrics_id)
            if row is None or row.lines or not _is_choice(session, row):
                continue
            rec = have.get((song_key(row.song.content_hash), row.external_id))
            if rec is None or problem("lyrics", song_key(row.song.content_hash), {**rec, "updated_at": EPOCH}):
                continue
            row.lines = [LyricLine(sequence=i, start_time=s, end_time=e, text=t) for i, (s, e, t) in enumerate(rec["lines"])]
            row.is_synced = bool(rec.get("is_synced"))
            for other in row.song.lyrics:
                other.is_active = other is row
            row.song.lyrics_status = LyricsStatus.found
            done += 1
        session.commit()
    finally:
        session.info.pop("sync_no_track", None)
    return done


def fill_lyrics(session: Session, client: LrclibClient, ids: list[int]) -> int:
    """Fetch the lines of the chosen LRCLIB lyrics and make them the song's active lyrics. Returns how many were filled; rows that cannot be
    fetched now (no service address, service down, entry gone) stay as they are for the next round."""
    cfg = load_settings(session)
    if not cfg.lyrics_service_url or not ids:
        return 0
    lrclib = CachedLrclib(client, session, cfg.lyrics_cache_ttl_days)
    done = 0
    session.info["sync_no_track"] = True  # the choice keeps the stamp it arrived with
    try:
        for lyrics_id in ids:
            row = session.get(Lyrics, lyrics_id)
            if row is None or row.lines or not (row.external_id or "").isdigit() or not _is_choice(session, row):
                continue
            session.commit()  # nothing pending while LRCLIB is asked
            try:
                cand = lrclib.get_by_id(int(row.external_id))
            except LrclibUnavailable:
                break
            text = (cand.synced_lyrics or cand.plain_lyrics) if cand else None
            if not text:
                continue
            norm = normalize(parse_lyrics_text(text), row.song.duration)
            row.lines = [LyricLine(sequence=i, start_time=l.start, end_time=l.end, text=l.text) for i, l in enumerate(norm.lines)]
            row.is_synced = norm.is_synced
            for other in row.song.lyrics:
                other.is_active = other is row
            row.song.lyrics_status = LyricsStatus.found
            done += 1
            session.commit()  # row by row
    finally:
        session.info.pop("sync_no_track", None)
    return done
