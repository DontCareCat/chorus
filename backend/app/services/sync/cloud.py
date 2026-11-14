"""A sync round and backups against Google Drive for one Chorus account (the plan's §3 and §7). The scheduling around it is in runner.py."""
import gzip
import hashlib
import json
import re
import socket
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from sqlalchemy.orm import Session

from app.core.config import settings as env
from app.core.errors import AppError
from app.db.models import SyncState, User
from app.db.models.types import utcnow
from app.services.sync import backup as backup_service
from app.services.sync import secrets
from app.services.sync.apply import apply_state
from app.services.sync.export import build_state
from app.services.sync.google import SCOPES, AuthError, Drive, GoogleError, OAuth, Tokens  # noqa: F401
from app.services.sync.lyrics_fetch import pending_ids
from app.services.sync.merge import merge_states
from app.services.sync.model import SCHEMA, is_state
from app.services.sync.track import device_id

ROOT = "chorus-sync/v1/"
DEVICE_QUERY = "appProperties has { key='kind' and value='device' }"
BACKUP_QUERY = "appProperties has { key='kind' and value='backup' }"
BACKUP_EVERY = timedelta(days=1)
UNREACHABLE_AFTER = timedelta(minutes=1)  # Google answering with errors is only reported once it has gone on this long


def device_file(device: str) -> str:
    return f"{ROOT}devices/{device}.json.gz"


# ---------- the state row ----------
def get_state(session: Session, user: User) -> SyncState | None:
    return session.get(SyncState, user.id)


def ensure_state(session: Session, user: User) -> SyncState:
    st = session.get(SyncState, user.id)
    if st is None:
        st = SyncState(user_id=user.id, device_id=device_id(session), device_name=socket.gethostname().split(".")[0][:100] or "Chorus")
        session.add(st)
        session.flush()
    return st


def connected(st: SyncState | None) -> bool:
    return st is not None and bool(st.refresh_token_enc)


def oauth_client(http=None) -> OAuth:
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
    return Drive(env.google_drive_base, TokenSource(oauth_client(http), token), http, **kw)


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


# ---------- the round ----------
@dataclass
class RoundResult:
    pulled: int = 0
    pushed: bool = False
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
    local = build_state(session, user, st.device_name, {"googleEmail": st.google_email})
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
            doc = json.loads(gzip.decompress(drive.get_media(f["id"])))
        except (OSError, EOFError, ValueError):
            continue  # a file that is not a state (half uploaded, damaged): left for the next round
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
    if fetch_lyrics:  # lyrics another device chose arrive as an id: the lines are fetched here (this also catches up after a restore, or a lyrics service set later)
        ids = pending_ids(session)
        if ids:
            out.lyrics_filled = fetch_lyrics(session, ids)
    st = ensure_state(session, user)
    st.last_pull = json.dumps(marks)

    new = build_state(session, user, st.device_name, {"googleEmail": st.google_email})
    h = state_hash(new)
    if own is None or h != st.last_push_hash:
        props = {"kind": "device", "deviceId": new["deviceId"], "deviceName": st.device_name.encode()[:100].decode(errors="ignore"), "schema": str(SCHEMA), "platform": "server"}
        data = gzip.compress(json.dumps(new, separators=(",", ":"), ensure_ascii=False).encode())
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
    name = f"{ROOT}backups/chorus-backup-{now.strftime('%Y%m%dT%H%M%SZ')}-{name_part}.json.gz"
    props = {"kind": "backup", "created": doc["createdAt"], "deviceName": st.device_name.encode()[:100].decode(errors="ignore"), "auto": "1" if auto else "0", "reason": reason or ("auto" if auto else "manual")}
    f = drive.create(name, gzip.compress(json.dumps(doc, ensure_ascii=False).encode()), props)
    st.last_backup_at, st.last_backup_hash = now, _backup_hash(doc)
    session.commit()
    if auto:  # only automatic backups are pruned: the ones the person made by hand stay
        old = sorted((b for b in drive.list(BACKUP_QUERY) if (b.get("appProperties") or {}).get("auto") == "1"), key=lambda b: b["appProperties"].get("created", ""), reverse=True)
        for b in old[max(st.backups_keep, 1):]:
            drive.delete(b["id"])
    return _backup_row(f)


def _backup_row(f: dict) -> dict:
    p = f.get("appProperties") or {}
    return {"id": f["id"], "created": p.get("created", f.get("modifiedTime")), "device": p.get("deviceName", ""), "size": int(f.get("size") or 0), "auto": p.get("auto") == "1", "kind": p.get("reason") or ("auto" if p.get("auto") == "1" else "manual")}


def list_backups(drive: Drive) -> list[dict]:
    return sorted((_backup_row(f) for f in drive.list(BACKUP_QUERY)), key=lambda b: b["created"], reverse=True)


def restore_from_drive(session: Session, user: User, drive: Drive, file_id: str) -> dict:
    raw = drive.get_media(file_id)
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
    if st is None or not st.backups_enabled:
        return False
    now = now or utcnow()
    if st.last_backup_at is not None and now - st.last_backup_at < BACKUP_EVERY:
        return False
    return st.last_backup_hash != _backup_hash(backup_service.export_backup(session, user, now))


# ---------- storage and audio in Drive ----------
AUDIO_QUERY = "appProperties has { key='kind' and value='audio' }"


def storage(drive: Drive) -> dict:
    """Drive's quota and what Chorus holds of it (the files of its app folder), audio apart."""
    q = drive.quota()
    mine = drive.list(f"name contains '{ROOT}'")
    audio = [f for f in mine if (f.get("appProperties") or {}).get("kind") == "audio"]
    return {
        "limit": q["limit"], "usage": q["usage"], "chorus": sum(int(f.get("size") or 0) for f in mine),
        "audio_files": len(audio), "audio_bytes": sum(int(f.get("size") or 0) for f in audio),
    }


def remove_audio(session: Session, user: User, drive: Drive) -> dict:
    """Deletes the audio files this app put in Drive and switches audio sync off. The songs stay on every device that has the file."""
    for f in drive.list(AUDIO_QUERY):
        drive.delete(f["id"])
    st = ensure_state(session, user)
    st.audio_enabled = False
    session.commit()
    return storage(drive)
