"""Backup and restore of one Chorus account as a JSON file, in the shape of the phone app's `chorus-backup` (format, schema, createdAt, profile,
tables) so a web backup can be restored on the phone later. The tables are keyed by sync keys (`sync_key` in every row) instead of row ids,
which differ on every device. Audio files are not in it. The library is shared, so a restore never removes a song, it brings back what the file says."""
import gzip
import json
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core.config import settings as env
from app.core.errors import AppError
from app.db.models import DictionaryEntry, Game, Playlist, PlaylistSong, User, UserTheme
from app.services.sync import hlc, schema
from app.services.sync.apply import apply_state
from app.services.sync.export import build_records
from app.services.sync.model import PROFILE_FIELDS, PROFILE_KEY, SYNCED_SETTINGS, iso
from app.services.sync.track import clock

BACKUP_FORMAT = "chorus-backup"
BACKUP_SCHEMA = 19  # the web database's migration number; the phone counts its own (the `platform` field says which)
PLATFORM = "web"
MAX_BACKUP_BYTES = 200 * 1024 * 1024

TABLE_OF = {"songs": "songs", "lyrics": "lyrics", "timing": "song_timing", "games": "games", "dictionary": "dictionary_entries", "playlists": "playlists", "themes": "user_themes", "settings": "app_settings"}
REQUIRED = {  # what a row must have for the restore to work with it
    "songs": ("title", "artist", "language", "kind"), "lyrics": ("source", "is_synced"), "timing": ("times",), "games": ("song_key", "score", "started_at", "finished_at"),
    "dictionary": ("language", "word", "surface"), "playlists": ("name", "songs"), "settings": ("value",),
    "themes": ("name", "base", "colors", "effects"),
}


def backups_dir() -> Path:
    """Next to the media folder, i.e. in the data folder (user data never lives in the app folder)."""
    return Path(env.media_dir).resolve().parent / "backups"


def export_backup(session: Session, user: User, now: datetime | None = None) -> dict:
    records, _ = build_records(session, user, with_lines=True)
    tables = {TABLE_OF[kind]: [{"sync_key": key, **rec} for key, rec in records[kind].items()] for kind in TABLE_OF}
    profile = {f: getattr(user, f) for f in PROFILE_FIELDS}
    return {
        "format": BACKUP_FORMAT, "schema": BACKUP_SCHEMA, "platform": PLATFORM, "createdAt": iso(now or datetime.now(timezone.utc)),
        "profile": profile, "tables": tables,
    }


def read_backup(raw: bytes) -> dict:
    """The backup document in an uploaded file (plain or gzipped JSON); AppError when it is not one this server can restore."""
    if raw[:2] == b"\x1f\x8b":
        try:
            raw = gzip.decompress(raw)
        except (OSError, EOFError) as e:
            raise AppError("invalid_backup", "That file is not a Chorus backup.", 422) from e
    try:
        doc = json.loads(raw.decode("utf-8-sig"))
    except (ValueError, UnicodeDecodeError) as e:
        raise AppError("invalid_backup", "That file is not a Chorus backup.", 422) from e
    if not isinstance(doc, dict) or doc.get("format") != BACKUP_FORMAT or not isinstance(doc.get("tables"), dict):
        raise AppError("invalid_backup", "That file is not a Chorus backup.", 422)
    if doc.get("platform") != PLATFORM:
        raise AppError("backup_other_platform", "That backup was made by the phone app. Restoring it here is not supported yet.", 422)
    if not isinstance(doc.get("schema"), int) or doc["schema"] > BACKUP_SCHEMA:
        raise AppError("backup_too_new", "That backup was made by a newer version of Chorus. Update the app first.", 422)
    return doc


def _records(doc: dict) -> dict:
    out = {kind: {} for kind in TABLE_OF}
    for kind, table in TABLE_OF.items():
        rows = doc["tables"].get(table, [])
        if not isinstance(rows, list):
            raise AppError("invalid_backup", f"The backup's {table} are damaged.", 422)
        for row in rows:
            if not isinstance(row, dict) or not isinstance(row.get("sync_key"), str) or any(f not in row for f in REQUIRED[kind]):
                raise AppError("invalid_backup", f"The backup's {table} are damaged.", 422)
            out[kind][row["sync_key"]] = {k: v for k, v in row.items() if k != "sync_key"}
    out["settings"] = {k: v for k, v in out["settings"].items() if k in SYNCED_SETTINGS}
    return out


def save_before_restore(session: Session, user: User, now: datetime | None = None) -> Path:
    """What is here now, kept in the data folder before a restore replaces it."""
    now = now or datetime.now(timezone.utc)
    folder = backups_dir()
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"chorus-backup-before-restore-{now.strftime('%Y%m%dT%H%M%SZ')}-{user.username}.json"
    path.write_text(json.dumps(export_backup(session, user, now), ensure_ascii=False), encoding="utf-8")
    return path


def restore_backup(session: Session, user: User, doc: dict, now: datetime | None = None) -> dict:
    """Replace the account's games, words, playlists, settings and profile with the backup's, and bring back its songs' facts and lyrics choices.
    Everything restored is stamped as changed now, so a following sync makes the other devices follow (and what the restore removed is deleted there too).
    The file is checked completely first, and the whole replacement is one transaction: when anything fails nothing has changed."""
    records = _records(doc)
    records["settings"] = schema.sanitize({"settings": records["settings"]})[0]["settings"]  # a setting that does not fit is left out, not fatal
    profile = {f: doc.get("profile", {}).get(f, getattr(user, f)) for f in PROFILE_FIELDS}
    records["profile"] = {PROFILE_KEY: {"updated_at": hlc.EPOCH, **profile}}
    try:
        schema.sanitize(records, strict=True)
    except ValueError as e:
        raise AppError("invalid_backup", f"The backup is damaged ({e}).", 422) from e
    saved = save_before_restore(session, user, now)
    try:
        for game in session.scalars(select(Game).where(Game.user_id == user.id)):
            session.delete(game)  # answers go with it
        for entry in session.scalars(select(DictionaryEntry).where(DictionaryEntry.user_id == user.id)):
            session.delete(entry)  # tombstones are written for these (change tracking), and dropped again below for the words the backup has
        for p in session.scalars(select(Playlist).where(Playlist.user_id == user.id)):
            session.execute(delete(PlaylistSong).where(PlaylistSong.playlist_id == p.id))
            session.delete(p)
        if "user_themes" in doc["tables"]:  # a backup from before themes says nothing about them: they stay
            for theme in session.scalars(select(UserTheme).where(UserTheme.user_id == user.id)):
                session.delete(theme)
        session.flush()  # (the tombstones of the clearing exist from here, with stamps older than the ones below)
        clock_ = clock(session)
        for kind, recs in records.items():
            if kind != "games":
                for rec in recs.values():
                    rec["updated_at"] = clock_.now()
        _, tombstones = build_records(session, user)
        for entity in tombstones:  # a word or playlist the backup has was just deleted by the clearing above, but it is back
            for key in [k for k in tombstones[entity] if k in records[entity]]:
                del tombstones[entity][key]
        res = apply_state(session, user, {"records": records, "tombstones": tombstones}, commit=False)
        session.commit()
    except BaseException:
        session.rollback()
        raise
    return {
        "songs": len(records["songs"]), "games": len(records["games"]) - res.games_waiting, "words": len(records["dictionary"]), "playlists": len(records["playlists"]),
        "saved_as": saved.name, "lyrics_to_fetch": res.lyrics_to_fetch,
    }
