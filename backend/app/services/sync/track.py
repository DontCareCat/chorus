"""Change tracking: before every flush, rows whose synced fields changed get the clock's stamp in `sync_updated_at`, and a deleted row
(or a hidden song) leaves a tombstone, so the sync round knows what changed without the services that write the data knowing about sync.

Sync's own writes (sync.apply, backup restore) set `session.info["sync_no_track"]` and bring their own stamps.
"""
import json
import threading
import uuid
from contextlib import contextmanager

from sqlalchemy import event, func, inspect, select
from sqlalchemy.orm import Session

from app.db.models import AppSetting, DictionaryEntry, DictionaryExample, Lyrics, LyricsSource, Playlist, PlaylistSong, Song, SyncTombstone, User, UserTheme
from app.services.sync.hlc import HLC, clock_for, parse_stamp
from app.services.sync.model import PROFILE_FIELDS, SYNCED_SETTINGS, song_key, theme_key

DEVICE_ID_SETTING = "sync_device_id"  # in app_settings, but not a RuntimeSettings field: never synced
SONG_FIELDS = ("title", "artist", "album", "language", "language_source", "lyrics_offset")
WORD_FIELDS = (
    "surface", "lemma", "article", "translation", "translation_language", "pos", "zipf", "source", "meaning_edited", "suspended", "added_at",
)
KEY_FIELDS = ("language", "word")


def device_id(session: Session) -> str:
    """This install's id (made on first use, saved with the next commit). One per database, shared by every account on it."""
    row = session.info.get("sync_device_row")
    if row is None or row not in session:
        row = session.get(AppSetting, DEVICE_ID_SETTING)
        if row is None:
            row = AppSetting(key=DEVICE_ID_SETTING, value=json.dumps(uuid.uuid4().hex))
            session.add(row)  # (a row added while a flush is under way is part of that flush)
        session.info["sync_device_row"] = row
    return json.loads(row.value)


def account_device_id(session: Session, user: User) -> str:
    """The device id of one Chorus account on this server: it names the account's own state file and tells its own records from the other accounts' (two
    accounts here may link the same Google account, and must not write one file or take each other's data for their own). Stamps still come from the server's clock."""
    return f"{device_id(session)}-{user.id}"


_seeded: set[str] = set()
_seed_lock = threading.Lock()


def _seed(session: Session, hlc: HLC) -> None:
    """After a restart the clock knows nothing: it must not issue a stamp below one it issued before (or merged), or a new edit loses to an old one."""
    with _seed_lock:
        if hlc.device_id in _seeded:
            return
        best = ""
        for col in (Song.sync_updated_at, Song.sync_timing_at, Lyrics.sync_updated_at, DictionaryEntry.sync_updated_at, Playlist.sync_updated_at, UserTheme.sync_updated_at, AppSetting.sync_updated_at, User.sync_updated_at, SyncTombstone.deleted_at):
            top = session.scalar(select(func.max(col)))
            if top and top > best:
                try:
                    parse_stamp(top)
                    best = top
                except ValueError:
                    pass
        if best:
            hlc.observe(best)
        _seeded.add(hlc.device_id)


def clock(session: Session) -> HLC:
    hlc = clock_for(device_id(session))
    if hlc.device_id not in _seeded:
        with session.no_autoflush:
            _seed(session, hlc)
    return hlc


@contextmanager
def machine_made(session: Session):
    """Changes made by the app itself (lyrics found by a lookup, a language detected from them) carry no stamp, so they never outrank something a person chose
    on another device: they are what any device would have found."""
    before = session.info.get("sync_machine")
    session.info["sync_machine"] = True
    try:
        yield
    finally:
        if before is None:
            session.info.pop("sync_machine", None)
        else:
            session.info["sync_machine"] = before


def word_key(language: str, word: str) -> str:
    return f"{language}:{word}"


def _default_of(key: str):
    from app.services.settings import RuntimeSettings

    return RuntimeSettings.model_fields[key].get_default(call_default_factory=True)


def put_tombstone(session: Session, entity: str, key: str, at: str, user_id: int | None = None) -> None:
    row = session.scalar(select(SyncTombstone).where(SyncTombstone.entity == entity, SyncTombstone.sync_key == key, SyncTombstone.user_id == user_id))
    if row is None:
        session.add(SyncTombstone(entity=entity, sync_key=key, user_id=user_id, deleted_at=at))
    elif at > row.deleted_at:
        row.deleted_at = at


def drop_tombstone(session: Session, entity: str, key: str, user_id: int | None = None) -> None:
    for row in session.scalars(select(SyncTombstone).where(SyncTombstone.entity == entity, SyncTombstone.sync_key == key, SyncTombstone.user_id == user_id)):
        session.delete(row)


def _changed(obj, *fields: str) -> bool:
    state = inspect(obj)
    return any(state.attrs[f].history.has_changes() for f in fields)


def _was(obj, field: str):
    """The value a persistent object had before this flush's changes (None when it did not change)."""
    old = inspect(obj).attrs[field].history.deleted
    return old[0] if old else None


def _stamp(obj, at: str) -> None:
    obj.sync_updated_at = at


change_listeners: list = []  # called (no arguments) after a commit that changed something that syncs: the runner schedules a round


def track_changes(session: Session, _context, _instances) -> None:
    if session.info.get("sync_no_track"):
        return
    new, dirty, deleted = list(session.new), [o for o in session.dirty if session.is_modified(o)], list(session.deleted)
    if not any(isinstance(o, (Song, Lyrics, DictionaryEntry, DictionaryExample, Playlist, PlaylistSong, UserTheme, AppSetting, User)) for o in (*new, *dirty, *deleted)):
        return
    session.info["sync_changed"] = True
    with session.no_autoflush:
        _track(session, new, dirty, deleted)


def _committed(session: Session) -> None:
    if session.info.pop("sync_changed", False):
        for callback in list(change_listeners):
            callback()


def _track(session: Session, new: list, dirty: list, deleted: list) -> None:
    gone_users = {o.id for o in deleted if isinstance(o, User)}  # their data goes with them: no tombstones to keep

    def stamp() -> str:
        return clock(session).now()

    machine = bool(session.info.get("sync_machine"))
    new_lyrics_songs = {o.song_id for o in new if isinstance(o, Lyrics)} | {o.song.id for o in new if isinstance(o, Lyrics) and o.song is not None and o.song.id is not None}

    for o in new:
        if isinstance(o, Lyrics) and o.sync_updated_at is None:
            if not (machine or o.source == LyricsSource.sidecar):  # lyrics found by the app (a lookup, a sidecar file) are not a choice anybody made
                _stamp(o, stamp())
        elif isinstance(o, DictionaryExample):
            _touch_word(session, o, stamp)
        elif isinstance(o, DictionaryEntry) and o.sync_updated_at is None:
            _stamp(o, stamp())
            drop_tombstone(session, "dictionary", word_key(o.language, o.word), o.user_id)
        elif isinstance(o, Playlist) and o.sync_updated_at is None:
            _stamp(o, stamp())
            drop_tombstone(session, "playlists", o.name.lower(), o.user_id)
        elif isinstance(o, UserTheme) and o.sync_updated_at is None:
            _stamp(o, stamp())
            drop_tombstone(session, "themes", theme_key(o.uuid), o.user_id)
        elif isinstance(o, PlaylistSong):
            _touch_playlist(session, o.playlist_id, stamp)
        elif isinstance(o, AppSetting) and o.key in SYNCED_SETTINGS and o.sync_updated_at is None and o.value != json.dumps(_default_of(o.key)):
            _stamp(o, stamp())  # (a setting saved at its default was never chosen: it must not outrank a choice made elsewhere)
    # a new Song is not stamped: until somebody edits it, it is the file's own tags, which every device reads the same way

    for o in dirty:
        if isinstance(o, Song):
            if _changed(o, "removed"):
                if o.removed:
                    put_tombstone(session, "songs", song_key(o.content_hash), stamp())
                else:
                    drop_tombstone(session, "songs", song_key(o.content_hash))
                    _stamp(o, stamp())
            if _changed(o, *SONG_FIELDS) and not _changed(o, "sync_updated_at"):
                changed = {f for f in SONG_FIELDS if _changed(o, f)}
                detected = changed <= {"language", "language_source", "lyrics_offset"} and o.language_source == "detected" and "lyrics_offset" not in changed
                reset = changed == {"lyrics_offset"} and o.id in new_lyrics_songs  # the offset went back to 0 because other lyrics arrived
                if not (machine or detected or reset):
                    _stamp(o, stamp())
            if _changed(o, "lyrics_times_edited") and not _changed(o, "sync_timing_at"):
                o.sync_timing_at = stamp()
        elif isinstance(o, DictionaryEntry):
            if _changed(o, *KEY_FIELDS):  # the word was renamed (a lemma settled): the old key is gone
                lang, word = _was(o, "language") or o.language, _was(o, "word") or o.word
                put_tombstone(session, "dictionary", word_key(lang, word), stamp(), o.user_id)
                drop_tombstone(session, "dictionary", word_key(o.language, o.word), o.user_id)
            if (_changed(o, *WORD_FIELDS, *KEY_FIELDS)) and not _changed(o, "sync_updated_at"):
                _stamp(o, stamp())
        elif isinstance(o, Playlist):
            if _changed(o, "name"):
                old = _was(o, "name")
                if old and old.lower() != o.name.lower():
                    put_tombstone(session, "playlists", old.lower(), stamp(), o.user_id)
                    drop_tombstone(session, "playlists", o.name.lower(), o.user_id)
            if _changed(o, "name", "updated_at") and not _changed(o, "sync_updated_at"):
                _stamp(o, stamp())
        elif isinstance(o, PlaylistSong):
            _touch_playlist(session, o.playlist_id, stamp)
        elif isinstance(o, UserTheme):
            if _changed(o, "name", "base", "data") and not _changed(o, "sync_updated_at"):
                _stamp(o, stamp())
        elif isinstance(o, AppSetting):
            if o.key in SYNCED_SETTINGS and _changed(o, "value") and not _changed(o, "sync_updated_at"):
                _stamp(o, stamp())
        elif isinstance(o, User):
            if _changed(o, *PROFILE_FIELDS) and not _changed(o, "sync_updated_at"):
                _stamp(o, stamp())

    for o in dirty:
        if isinstance(o, DictionaryExample) and _changed(o, "sentence", "translation", "audio_start", "audio_end", "song_id"):
            _touch_word(session, o, stamp)

    for o in deleted:
        if isinstance(o, DictionaryExample):
            _touch_word(session, o, stamp)
        elif isinstance(o, Song):
            put_tombstone(session, "songs", song_key(o.content_hash), stamp())
        elif isinstance(o, DictionaryEntry) and o.user_id not in gone_users:
            put_tombstone(session, "dictionary", word_key(o.language, o.word), stamp(), o.user_id)
        elif isinstance(o, Playlist) and o.user_id not in gone_users:
            put_tombstone(session, "playlists", o.name.lower(), stamp(), o.user_id)
        elif isinstance(o, UserTheme) and o.user_id not in gone_users:
            put_tombstone(session, "themes", theme_key(o.uuid), stamp(), o.user_id)
        elif isinstance(o, PlaylistSong):
            _touch_playlist(session, o.playlist_id, stamp)


def _touch_word(session: Session, example: DictionaryExample, stamp) -> None:
    """A word's examples travel with its text: adding or removing one is a change of the word."""
    entry = example.entry if example.entry is not None else (session.get(DictionaryEntry, example.entry_id) if example.entry_id is not None else None)
    if entry is not None and entry not in session.deleted and not inspect(entry).attrs.sync_updated_at.history.has_changes():
        entry.sync_updated_at = stamp()


def _touch_playlist(session: Session, playlist_id: int | None, stamp) -> None:
    """The members of a playlist changed: the playlist as a whole is what syncs."""
    p = session.get(Playlist, playlist_id) if playlist_id is not None else None
    if p is not None and p not in session.deleted and not inspect(p).attrs.sync_updated_at.history.has_changes():
        p.sync_updated_at = stamp()


event.listen(Session, "before_flush", track_changes)
event.listen(Session, "after_commit", _committed)
event.listen(Session, "after_soft_rollback", lambda session, _prev: session.info.pop("sync_changed", False))
