"""A sync round and backups against Google Drive for one Chorus account (the plan's §3 and §7). The scheduling around it is in runner.py."""
import base64
import gzip
import hashlib
import json
import re
import socket
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings as env
from app.core.errors import AppError
from app.db.models import AppSetting, DictionaryEntry, Lyrics, LyricsSource, Playlist, Song, SyncState, User
from app.db.models.types import utcnow
from app.services.sync import backup as backup_service
from app.services.sync import audio, crypto, secrets
from app.services.sync.apply import apply_state
from app.services.sync.export import build_state
from app.services.sync.google import SCOPES, AuthError, Drive, GoogleError, OAuth, Tokens  # noqa: F401
from app.services.sync.lyrics_fetch import fill_from_backup, pending_ids
from app.services.sync.merge import merge_states
from app.services.settings import RuntimeSettings
from app.services.sync.hlc import format_stamp
from app.services.sync.model import SCHEMA, SYNCED_SETTINGS, is_state
from app.services.sync.track import account_device_id, clock, device_id

ROOT = "chorus-sync/v1/"
DEVICE_QUERY = "appProperties has { key='kind' and value='device' }"
BACKUP_QUERY = "appProperties has { key='kind' and value='backup' }"
BACKUP_EVERY = timedelta(days=1)
UNREACHABLE_AFTER = timedelta(minutes=1)  # Google answering with errors is only reported once it has gone on this long


KEY_QUERY = "appProperties has { key='kind' and value='key' }"


def device_file(device: str) -> str:
    return f"{ROOT}devices/{device}.enc"


class NeedsPassword(Exception):
    """There is no data key on this server yet (it has to be chosen or typed in first)."""


# ---------- the data key (crypto.py) ----------
def data_key(st: SyncState) -> bytes:
    token = secrets.decrypt(st.data_key_enc or "") if st.data_key_enc else None
    if not token or not st.key_id or st.key_state != "ready":
        raise NeedsPassword
    return base64.b64decode(token)


def _store_key(st: SyncState, key: bytes, key_id: str) -> None:
    st.data_key_enc, st.key_id, st.key_state = secrets.encrypt(base64.b64encode(key).decode()), key_id, "ready"


def _forget_key(st: SyncState, state: str) -> None:
    st.data_key_enc, st.key_id, st.key_state = None, None, state


def check_key(session: Session, user: User, drive: Drive) -> str:
    """Where the cloud copy's key stands for this server: ready, set (no key file in Drive yet: the person chooses a password) or enter (there is one
    and this server does not have its key: the person types the password). Looks at the key file's id only, nothing is downloaded."""
    st = ensure_state(session, user)
    files = drive.list(KEY_QUERY)
    if not files:
        _forget_key(st, "set")
    else:
        props = files[0].get("appProperties") or {}
        st.key_info = json.dumps({"device": props.get("deviceName", ""), "at": props.get("created", "")})
        found = props.get("keyId")
        if not (st.data_key_enc and st.key_id and st.key_id == found):
            _forget_key(st, "enter")
        elif st.key_state != "ready":
            st.key_state = "ready"
    session.commit()
    return st.key_state


def set_password(session: Session, user: User, drive: Drive, password: str) -> None:
    st = ensure_state(session, user)
    if st.key_state not in ("set", "check") or drive.list(KEY_QUERY):
        raise AppError("sync_key_exists", "This Google account already has a sync password.", 409)
    if len(password) < crypto.MIN_PASSWORD:
        raise AppError("weak_sync_password", f"Use at least {crypto.MIN_PASSWORD} characters for the sync password.", 422)
    doc, key = crypto.new_key(password)
    now = utcnow()
    props = {"kind": "key", "keyId": doc["keyId"], "deviceName": st.device_name.encode()[:100].decode(errors="ignore"), "created": now.isoformat()}
    drive.create(crypto.KEY_FILE, json.dumps(doc).encode(), props, mime="application/json")
    st.key_info = json.dumps({"device": st.device_name, "at": props["created"]})
    _store_key(st, key, doc["keyId"])
    session.commit()


def enter_password(session: Session, user: User, drive: Drive, password: str) -> None:
    st = ensure_state(session, user)
    files = drive.list(KEY_QUERY)
    if not files:
        _forget_key(st, "set")
        session.commit()
        raise AppError("sync_key_missing", "There is no sync password in this Google account any more. Choose one.", 409)
    try:
        doc = crypto.parse_key_file(drive.get_media(files[0]["id"]))
        key = crypto.unwrap(doc, password)
    except crypto.WrongPassword:
        raise AppError("wrong_sync_password", "That is not the sync password.", 422)
    except crypto.BadFile as e:
        raise AppError("sync_key_unreadable", str(e), 422)
    _store_key(st, key, doc["keyId"])
    session.commit()


def change_password(session: Session, user: User, drive: Drive, current: str, new: str) -> None:
    """The same data key, wrapped by a new password: the files in Drive are not touched, and devices that already have the key keep working."""
    st = ensure_state(session, user)
    data_key(st)  # connected and unlocked
    if len(new) < crypto.MIN_PASSWORD:
        raise AppError("weak_sync_password", f"Use at least {crypto.MIN_PASSWORD} characters for the sync password.", 422)
    files = drive.list(KEY_QUERY)
    if not files:
        raise AppError("sync_key_missing", "There is no sync password in this Google account any more.", 409)
    try:
        key = crypto.unwrap(crypto.parse_key_file(drive.get_media(files[0]["id"])), current)
    except crypto.WrongPassword:
        raise AppError("wrong_sync_password", "That is not the sync password.", 422)
    except crypto.BadFile as e:
        raise AppError("sync_key_unreadable", str(e), 422)
    doc, _ = crypto.new_key(new, data_key=key, key_id=st.key_id)
    drive.update(files[0]["id"], json.dumps(doc).encode(), files[0].get("appProperties"), mime="application/json")


def start_over(session: Session, user: User, drive: Drive) -> None:
    """The password was forgotten: the cloud copy (states, backups and the key file) is deleted, and this server uploads its own again under a new password.
    Nothing local is touched; other devices are asked for the new password."""
    st = ensure_state(session, user)
    for f in drive.list(f"name contains '{ROOT}'"):
        if (f.get("appProperties") or {}).get("kind") != "audio":
            drive.delete(f["id"])
    _forget_key(st, "set")
    st.last_pull = st.last_push_hash = st.last_backup_hash = None
    st.last_backup_at = None
    session.commit()


def _seal(st: SyncState, plain: bytes) -> bytes:
    return crypto.encrypt(data_key(st), st.key_id, gzip.compress(plain, mtime=0))  # type: ignore[arg-type]


def _open(st: SyncState, blob: bytes) -> bytes:
    return gzip.decompress(crypto.decrypt(data_key(st), st.key_id, blob))  # type: ignore[arg-type]


# ---------- the state row ----------
def get_state(session: Session, user: User) -> SyncState | None:
    return session.get(SyncState, user.id)


def ensure_state(session: Session, user: User) -> SyncState:
    st = session.get(SyncState, user.id)
    if st is None:
        st = SyncState(user_id=user.id, device_id=account_device_id(session, user), device_name=socket.gethostname().split(".")[0][:100] or "Chorus")
        session.add(st)
        session.flush()
    elif st.device_id != account_device_id(session, user):
        st.device_id = account_device_id(session, user)  # (a row made before the id was per account)
    return st


def connected(st: SyncState | None) -> bool:
    return st is not None and bool(st.refresh_token_enc)


def oauth_client(http=None, web: bool = False) -> OAuth:
    """`web`: the "Web application" client (the popup); otherwise the "TVs and Limited Input devices" one (the code)."""
    if web:
        return OAuth(env.google_oauth_base, env.google_web_client_id, env.google_web_client_secret, http)
    return OAuth(env.google_oauth_base, env.google_client_id, env.google_client_secret, http)


class TokenSource:
    """Access tokens from the refresh token, kept until a minute before they run out."""

    def __init__(self, oauth: OAuth, refresh_token: str, clock: Callable[[], datetime] = utcnow):
        self.oauth, self.refresh_token, self.clock = oauth, refresh_token, clock
        self._token: str | None = None
        self._until = datetime.min.replace(tzinfo=timezone.utc)

    def __call__(self) -> str:
        if self._token is None or self.clock() >= self._until:
            t = self.oauth.refresh(self.refresh_token)
            self._token, self._until = t.access_token, self.clock() + timedelta(seconds=max(t.expires_in - 60, 0))
        return self._token

    def invalidate(self) -> None:
        self._token = None


def make_drive(st: SyncState, http=None, **kw) -> Drive:
    token = secrets.decrypt(st.refresh_token_enc or "")
    if not token:
        raise AuthError("Google Drive needs you to sign in again.")
    return Drive(env.google_drive_base, TokenSource(oauth_client(http, web=st.oauth_kind == "web"), token), http, **kw)  # a refresh token only works with the client that issued it


# ---------- errors for the status line ----------
def set_error(st: SyncState, err: GoogleError | None, now: datetime | None = None) -> None:
    if err is None:
        st.last_error = None
        return
    now = now or utcnow()
    old = json.loads(st.last_error) if st.last_error else {}
    since = old.get("since") if old.get("kind") == err.kind else None
    st.last_error = json.dumps({"kind": err.kind, "message": str(err), "since": since or now.isoformat()})


def error_of(st: SyncState | None, now: datetime | None = None) -> dict | None:
    """{kind, message} to show, or None (no error, or Google's errors are younger than a minute: the round is still retried quietly)."""
    if st is None or not st.last_error:
        return None
    e = json.loads(st.last_error)
    if e["kind"] == "unreachable" and (now or utcnow()) - datetime.fromisoformat(e["since"]) < UNREACHABLE_AFTER:
        return None
    return {"kind": e["kind"], "message": e["message"]}


def stamp_legacy(session: Session, user: User) -> None:
    """Once, before the first round: what a person made before sync existed has no stamp, and would lose to any stamped edit of another device. Words,
    playlists, uploaded lyrics, timing edits, manual languages and offsets get the time they were made; settings and profile fields that differ from the
    defaults are stamped now (nobody knows when they were chosen). Everything else (what the app found by itself) stays the oldest thing there is."""
    st = ensure_state(session, user)
    if st.legacy_stamped:
        return
    dev = device_id(session)
    now = clock(session).now()

    def at(dt: datetime | None) -> str:
        return format_stamp(int(dt.timestamp() * 1000), 0, dev) if dt else now

    session.info["sync_no_track"] = True
    try:
        for e in session.scalars(select(DictionaryEntry).where(DictionaryEntry.user_id == user.id, DictionaryEntry.sync_updated_at.is_(None))):
            e.sync_updated_at = at(e.added_at)
        for p in session.scalars(select(Playlist).where(Playlist.user_id == user.id, Playlist.sync_updated_at.is_(None))):
            p.sync_updated_at = at(p.updated_at)
        for r in session.scalars(select(Lyrics).where(Lyrics.sync_updated_at.is_(None), Lyrics.source == LyricsSource.upload)):
            r.sync_updated_at = at(r.created_at)
        for s in session.scalars(select(Song)):
            if s.lyrics_times_edited is not None and s.sync_timing_at is None:
                s.sync_timing_at = at(s.lyrics_times_edited_at or s.created_at)
            if s.sync_updated_at is None and (s.language_source == "manual" or s.lyrics_offset):
                s.sync_updated_at = at(s.created_at)
        for row in session.scalars(select(AppSetting).where(AppSetting.key.in_(SYNCED_SETTINGS), AppSetting.sync_updated_at.is_(None))):
            if row.value != json.dumps(RuntimeSettings.model_fields[row.key].get_default(call_default_factory=True)):
                row.sync_updated_at = now
        if user.sync_updated_at is None and (user.daily_card_limit != 0 or user.translation_language != "en" or user.dictionary_mode != "auto"):
            user.sync_updated_at = now
        st.legacy_stamped = True
        session.commit()
    finally:
        session.info.pop("sync_no_track", None)


# ---------- lyrics lines out of the backups ----------
BACKUPS_SEARCHED = 6
_searched: set[tuple[str, str, int]] = set()  # (device, backup file, lyrics row) already looked at: a backup never changes


def fill_from_backups(session: Session, st: SyncState, drive: Drive) -> int:
    """A device file names an LRCLIB choice by its id only; the backups carry the lines. The newest ones are read for what is still missing."""
    ids = pending_ids(session)
    if not ids:
        return 0
    done = 0
    session.commit()
    for b in list_backups(drive)[:BACKUPS_SEARCHED]:
        keys = {(st.device_name, b["id"], i) for i in ids}
        if keys <= _searched:
            continue
        try:
            doc = json.loads(_open(st, drive.get_media(b["id"])))
        except (OSError, EOFError, ValueError, crypto.BadFile, crypto.OtherKey):
            continue
        if isinstance(doc, dict):
            done += fill_from_backup(session, doc, ids)
        _searched.update(keys)
        ids = pending_ids(session)
        if not ids:
            break
    return done


# ---------- the round ----------
@dataclass
class RoundResult:
    pulled: int = 0
    pushed: bool = False
    needs_password: str | None = None  # "set" | "enter": nothing was done, the person has to choose / type the sync password
    newer_schema: list[str] = field(default_factory=list)  # names of devices whose files this version cannot read
    lyrics_filled: int = 0


def state_hash(state: dict) -> str:
    """What decides whether the file is uploaded again: the data and the device's name (the clock-free parts of the document)."""
    body = json.dumps({"records": state["records"], "tombstones": state["tombstones"], "name": state["deviceName"]}, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(body.encode()).hexdigest()


def run_round(session: Session, user: User, drive: Drive, fetch_lyrics: Callable[[Session, list[int]], int] | None = None, now: datetime | None = None) -> RoundResult:
    """Pull the other devices' files that changed, merge them in, push this device's own state if it changed. Commits."""
    st = ensure_state(session, user)
    out = RoundResult()
    if check_key(session, user, drive) != "ready":
        out.needs_password = st.key_state
        return out
    stamp_legacy(session, user)
    local = build_state(session, user, st.device_name, {"googleEmail": st.google_email})
    session.commit()  # nothing is left pending (the device id may have been made): no write lock is held while the network is used
    pulled_marks = json.loads(st.last_pull or "{}")
    files = drive.list(DEVICE_QUERY)
    remotes: list[dict] = []
    marks: dict[str, str] = {}
    own = None
    for f in files:
        props = f.get("appProperties") or {}
        did = props.get("deviceId") or ""
        if did == local["deviceId"]:
            own = f
            continue
        marks[did] = pulled_marks.get(did, "")
        if int(props.get("schema") or 1) > SCHEMA:
            out.newer_schema.append(props.get("deviceName") or did)
            continue
        if pulled_marks.get(did) == f["modifiedTime"]:
            continue
        try:
            doc = json.loads(_open(st, drive.get_media(f["id"])))
        except (OSError, EOFError, ValueError, crypto.BadFile, crypto.OtherKey):
            continue  # a file that is not a state of ours (half uploaded, damaged, written under a key from before a "start over"): left alone
        if not is_state(doc):
            continue
        remotes.append(doc)
        marks[did] = f["modifiedTime"]
    if remotes:
        merged = merge_states(local, remotes)
        res = apply_state(session, user, merged)
        out.pulled = len(remotes)
        if res.games_waiting:  # some games wait for lyrics that are not here yet: the files are read again next round
            for r in remotes:
                marks[r["deviceId"]] = pulled_marks.get(r["deviceId"], "")
    out.lyrics_filled = fill_from_backups(session, st, drive)  # first from the backups in Drive, which hold the lines: no service is asked for those
    if fetch_lyrics:  # lyrics another device chose arrive as an id: the lines are fetched here (this also catches up after a restore, or a lyrics service set later)
        ids = pending_ids(session)
        if ids:
            out.lyrics_filled += fetch_lyrics(session, ids)
    st = ensure_state(session, user)
    st.last_pull = json.dumps(marks)
    session.commit()  # (before the upload: SQLite would otherwise keep its write lock for the whole of it)

    new = build_state(session, user, st.device_name, {"googleEmail": st.google_email})
    h = state_hash(new)
    if own is None or h != st.last_push_hash:
        props = {"kind": "device", "deviceId": new["deviceId"], "deviceName": st.device_name.encode()[:100].decode(errors="ignore"), "schema": str(SCHEMA), "platform": "server"}
        data = _seal(st, json.dumps(new, separators=(",", ":"), ensure_ascii=False).encode())
        if own is None:
            drive.create(device_file(new["deviceId"]), data, props)
        else:
            drive.update(own["id"], data, props)
        st.last_push_hash = h
        out.pushed = True
    st.last_sync_at = now or utcnow()
    st.last_error = json.dumps({"kind": "newer_schema", "message": (", ".join(out.newer_schema) + (" uses" if len(out.newer_schema) == 1 else " use") + " a newer version of Chorus. Nothing is lost: syncing goes on after the update."), "since": utcnow().isoformat()}) if out.newer_schema else None
    session.commit()
    return out


# ---------- devices ----------
def list_devices(drive: Drive, st: SyncState) -> list[dict]:
    return sorted(
        ({"device_id": (f.get("appProperties") or {}).get("deviceId", ""), "name": (f.get("appProperties") or {}).get("deviceName", ""), "last_seen": f["modifiedTime"],
          "kind": (f.get("appProperties") or {}).get("platform", ""), "this_device": (f.get("appProperties") or {}).get("deviceId") == st.device_id} for f in drive.list(DEVICE_QUERY)),
        key=lambda d: (not d["this_device"], d["name"].lower()),
    )


def forget_device(drive: Drive, st: SyncState, device: str) -> None:
    if device == st.device_id:
        raise AppError("own_device", "This is the device you are using.", 409)
    for f in drive.list(DEVICE_QUERY):
        if (f.get("appProperties") or {}).get("deviceId") == device:
            drive.delete(f["id"])  # its records stay merged everywhere


# ---------- backups ----------
def _backup_hash(doc: dict) -> str:
    return hashlib.sha256(json.dumps({k: v for k, v in doc.items() if k != "createdAt"}, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def create_backup(session: Session, user: User, drive: Drive, auto: bool, now: datetime | None = None, reason: str | None = None) -> dict:
    """`reason`: auto | manual | restore (taken just before a restore). Only the automatic ones are pruned."""
    now = now or utcnow()
    st = ensure_state(session, user)
    doc = backup_service.export_backup(session, user, now)
    name_part = re.sub(r"[^A-Za-z0-9._-]+", "-", st.device_name).strip("-") or "device"
    name = f"{ROOT}backups/chorus-backup-{now.strftime('%Y%m%dT%H%M%SZ')}-{name_part}.enc"
    props = {"kind": "backup", "created": doc["createdAt"], "deviceName": st.device_name.encode()[:100].decode(errors="ignore"), "auto": "1" if auto else "0", "reason": reason or ("auto" if auto else "manual")}
    f = drive.create(name, _seal(st, json.dumps(doc, ensure_ascii=False).encode()), props)
    st.last_backup_at, st.last_backup_hash = now, _backup_hash(doc)
    session.commit()
    if auto:  # only automatic backups are pruned: the ones the person made by hand stay
        old = sorted((b for b in drive.list(BACKUP_QUERY) if (b.get("appProperties") or {}).get("auto") == "1"), key=lambda b: b["appProperties"].get("created", ""), reverse=True)
        for b in old[max(st.backups_keep, 1):]:
            drive.delete(b["id"])
    return _backup_row(f)


def _backup_row(f: dict) -> dict:
    p = f.get("appProperties") or {}
    return {"id": f["id"], "name": f.get("name", ""), "created": p.get("created", f.get("modifiedTime")), "device": p.get("deviceName", ""), "size": int(f.get("size") or 0), "auto": p.get("auto") == "1", "kind": p.get("reason") or ("auto" if p.get("auto") == "1" else "manual")}


def list_backups(drive: Drive) -> list[dict]:
    return sorted((_backup_row(f) for f in drive.list(BACKUP_QUERY)), key=lambda b: b["created"], reverse=True)


def backup_bytes(session: Session, user: User, drive: Drive, file_id: str) -> bytes:
    """The plain JSON of a backup in Drive (decrypted)."""
    st = ensure_state(session, user)
    try:
        return _open(st, drive.get_media(file_id))
    except (OSError, EOFError, crypto.BadFile, crypto.OtherKey) as e:
        raise AppError("backup_unreadable", "That backup cannot be read with this sync password.", 422) from e


def delete_backup(drive: Drive, file_id: str) -> None:
    if not any(b["id"] == file_id for b in drive.list(BACKUP_QUERY)):
        raise AppError("backup_not_found", "That backup is not in your Drive.", 404)
    drive.delete(file_id)


def restore_from_drive(session: Session, user: User, drive: Drive, file_id: str) -> dict:
    raw = backup_bytes(session, user, drive, file_id)
    backup_service.read_backup(raw)  # refuse a file that cannot be restored before anything is done
    create_backup(session, user, drive, auto=False, reason="restore")  # what is here now, in Drive, before it is replaced
    out = backup_service.restore_backup(session, user, backup_service.read_backup(raw))
    st = ensure_state(session, user)
    st.last_push_hash = None  # the restore is followed by a full push, so the other devices follow
    session.commit()
    return out


def auto_backup_due(session: Session, user: User, now: datetime | None = None) -> bool:
    """Daily, and only when something changed since the last backup."""
    st = get_state(session, user)
    if st is None or not st.backups_enabled or st.key_state != "ready":
        return False
    now = now or utcnow()
    if st.last_backup_at is not None and now - st.last_backup_at < BACKUP_EVERY:
        return False
    return st.last_backup_hash != _backup_hash(backup_service.export_backup(session, user, now))


# ---------- storage and audio in Drive ----------
def storage(drive: Drive) -> dict:
    """Drive's quota and what Chorus holds of it: the hidden folder's files plus the song files in the visible "Chorus" folder (audio apart)."""
    q = drive.quota()
    hidden = sum(int(f.get("size") or 0) for f in drive.list(f"name contains '{ROOT}'"))
    folder = audio.find_folder(drive)
    songs = audio.remote_files(drive, folder["id"]) if folder else {}
    audio_bytes = sum(int(f.get("size") or 0) for f in songs.values())
    return {"limit": q["limit"], "usage": q["usage"], "chorus": hidden + audio_bytes, "audio_files": len(songs), "audio_bytes": audio_bytes}


def remove_audio(session: Session, user: User, drive: Drive) -> dict:
    """Deletes the song files this app put in the Chorus folder and switches audio sync off. The songs stay on every device that has the file."""
    folder = audio.find_folder(drive)
    if folder:
        for f in audio.remote_files(drive, folder["id"]).values():
            drive.delete(f["id"])
    st = ensure_state(session, user)
    st.audio_enabled, st.audio_upload, st.audio_error = False, None, None
    session.commit()
    return storage(drive)
