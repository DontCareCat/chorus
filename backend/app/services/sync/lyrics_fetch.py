"""LRCLIB lyrics that another device chose arrive as an id; here the lines are fetched (apply_state names the rows in `lyrics_to_fetch`)."""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import LyricLine, Lyrics, LyricsSource, LyricsStatus
from app.services.lyrics.cache import CachedLrclib
from app.services.lyrics.lrc import parse_lyrics_text
from app.services.lyrics.lrclib import LrclibClient, LrclibUnavailable
from app.services.lyrics.normalizer import normalize
from app.services.settings import load_settings


def _is_choice(session: Session, row: Lyrics) -> bool:
    """Is this the lyrics the song has settled on (the newest choice)? An older placeholder (a choice that has since been replaced) is never fetched or switched on."""
    from app.services.sync.export import lyrics_choice

    return lyrics_choice(list(session.scalars(select(Lyrics).where(Lyrics.song_id == row.song_id)))).id == row.id


def pending_ids(session: Session) -> list[int]:
    """LRCLIB lyrics that were chosen (here or on another device) but have no lines yet: only the song's current choice counts."""
    return [r.id for r in session.scalars(select(Lyrics).where(Lyrics.source == LyricsSource.lrclib)) if not r.lines and _is_choice(session, r)]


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
