import time

import httpx
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.deps import current_user, get_google_http, get_sync_runner
from app.core.config import settings as env
from app.core.errors import AppError
from app.db.database import get_session
from app.db.models import SyncState, User
from app.services.sync import cloud, secrets
from app.services.sync.google import AuthError, DeviceCode, FlowDenied, FlowExpired, FlowPending, FlowSlowDown, GoogleError
from app.services.sync.runner import SyncRunner

router = APIRouter(prefix="/api/sync", tags=["sync"], dependencies=[Depends(current_user)])

_flows: dict[int, dict] = {}  # sign-ins under way, by Chorus account (in memory: a restart just starts the sign-in again)


class SyncSettingsIn(BaseModel):
    enabled: bool | None = None
    audio_enabled: bool | None = None
    backups_enabled: bool | None = None
    backups_keep: int | None = Field(None, ge=1, le=50)
    device_name: str | None = Field(None, min_length=1, max_length=100)


def available() -> bool:
    return bool(env.google_client_id)


def _need_available() -> None:
    if not available():
        raise AppError("sync_unavailable", "Cloud sync is not set up on this server: it has no Google client id.", 404)


def _need_account(user: User) -> None:
    if user.is_guest:
        raise AppError("guest_cannot_sync", "Sign in to your Chorus account to use cloud sync. The guest cannot connect Google Drive.", 403)


def _need_connected(session: Session, user: User) -> SyncState:
    _need_available()
    st = cloud.get_state(session, user)
    if not cloud.connected(st):
        raise AppError("sync_not_connected", "Connect Google Drive first.", 409)
    return st  # type: ignore[return-value]


def _google_error(e: GoogleError) -> AppError:
    if isinstance(e, AuthError):
        return AppError("sync_auth", str(e), 409)
    return AppError(f"sync_{e.kind}", str(e), 502)


def _status(session: Session, user: User, runner: SyncRunner) -> dict:
    st = cloud.get_state(session, user)
    is_connected = cloud.connected(st)
    err = cloud.error_of(st) if is_connected else None
    if not is_connected:
        state = "disconnected"
    elif runner.is_running(user.id):
        state = "syncing"
    elif err:
        state = err["kind"]
    elif st.last_sync_at is None:
        state = "never"
    else:
        state = "synced" if st.enabled else "paused"
    return {
        "available": available(), "guest": user.is_guest, "connected": is_connected, "state": state, "error_message": err["message"] if err else None,
        "google_email": st.google_email if is_connected else None, "enabled": bool(st and st.enabled), "audio_enabled": bool(st and st.audio_enabled),
        "backups_enabled": bool(st and st.backups_enabled), "backups_keep": st.backups_keep if st else 10, "device_id": st.device_id if st else None,
        "device_name": st.device_name if st else None, "last_sync_at": st.last_sync_at if is_connected else None, "last_backup_at": st.last_backup_at if is_connected else None,
        "flow": _flow_view(user.id),
    }


def _flow_view(user_id: int) -> dict | None:
    f = _flows.get(user_id)
    if f is None or time.monotonic() > f["expires"]:
        return None
    return {"user_code": f["user_code"], "verification_url": f["verification_url"], "expires_in": int(f["expires"] - time.monotonic())}


@router.get("/status")
def status(session: Session = Depends(get_session), user: User = Depends(current_user), runner: SyncRunner = Depends(get_sync_runner)):
    return _status(session, user, runner)


@router.post("/connect")
def connect(user: User = Depends(current_user), http: httpx.Client = Depends(get_google_http)):
    """Starts Google's device sign-in: the person opens the address on any device and types the code."""
    _need_available()
    _need_account(user)
    try:
        code: DeviceCode = cloud.oauth_client(http).start()
    except GoogleError as e:
        raise _google_error(e)
    _flows[user.id] = {
        "device_code": code.device_code, "user_code": code.user_code, "verification_url": code.verification_url, "interval": code.interval,
        "next_poll": time.monotonic() + code.interval, "expires": time.monotonic() + code.expires_in,
    }
    return _flow_view(user.id)


@router.get("/connect/poll")
def poll(
    session: Session = Depends(get_session), user: User = Depends(current_user), http: httpx.Client = Depends(get_google_http),
    runner: SyncRunner = Depends(get_sync_runner),
):
    """One look at whether the person has approved: pending | connected | expired | denied. The caller asks every few seconds; Google's own
    interval (and its "slow down") is kept here, so asking more often does no harm."""
    _need_available()
    f = _flows.get(user.id)
    if f is None:
        return {"status": "none"}
    now = time.monotonic()
    if now > f["expires"]:
        _flows.pop(user.id, None)
        return {"status": "expired"}
    if now < f["next_poll"]:
        return {"status": "pending"}
    f["next_poll"] = now + f["interval"]
    try:
        tokens = cloud.oauth_client(http).poll(f["device_code"])
    except FlowPending:
        return {"status": "pending"}
    except FlowSlowDown:
        f["interval"] += 5
        f["next_poll"] = now + f["interval"]
        return {"status": "pending"}
    except FlowExpired:
        _flows.pop(user.id, None)
        return {"status": "expired"}
    except FlowDenied:
        _flows.pop(user.id, None)
        return {"status": "denied"}
    except GoogleError as e:
        raise _google_error(e)
    if not tokens.refresh_token:
        _flows.pop(user.id, None)
        raise AppError("sync_no_refresh_token", "Google did not allow Chorus to stay connected. Try again.", 502)
    _flows.pop(user.id, None)
    first = not cloud.connected(cloud.get_state(session, user))
    st = cloud.ensure_state(session, user)
    st.refresh_token_enc, st.google_email, st.last_error = secrets.encrypt(tokens.refresh_token), tokens.email, None
    if first:
        st.enabled, st.backups_enabled = True, True
    session.commit()
    runner.refresh_enabled()
    runner.trigger(user.id)
    return {"status": "connected", "google_email": st.google_email}


@router.post("/connect/cancel")
def cancel(user: User = Depends(current_user)):
    _flows.pop(user.id, None)
    return {"ok": True}


@router.post("/disconnect")
def disconnect(
    session: Session = Depends(get_session), user: User = Depends(current_user), http: httpx.Client = Depends(get_google_http),
    runner: SyncRunner = Depends(get_sync_runner),
):
    """Revokes Google's access and forgets the token. Nothing local is touched, and nothing is deleted from Drive."""
    st = cloud.get_state(session, user)
    if st is not None and st.refresh_token_enc:
        token = secrets.decrypt(st.refresh_token_enc)
        if token and available():
            cloud.oauth_client(http).revoke(token)
    if st is not None:
        st.refresh_token_enc, st.google_email, st.enabled, st.last_pull, st.last_push_hash, st.last_error, st.last_sync_at = None, None, False, None, None, None, None
        session.commit()
    runner.refresh_enabled()
    runner.due.pop(user.id, None)
    return _status(session, user, runner)


@router.put("/settings")
def put_settings(body: SyncSettingsIn, session: Session = Depends(get_session), user: User = Depends(current_user), runner: SyncRunner = Depends(get_sync_runner)):
    st = _need_connected(session, user)
    for key, value in body.model_dump(exclude_unset=True).items():
        if value is not None:
            setattr(st, key, value)
    session.commit()
    runner.refresh_enabled()
    if body.enabled:
        runner.trigger(user.id)
    return _status(session, user, runner)


@router.post("/sync-now", status_code=202)
def sync_now(session: Session = Depends(get_session), user: User = Depends(current_user), runner: SyncRunner = Depends(get_sync_runner)):
    st = _need_connected(session, user)
    if not st.enabled:
        raise AppError("sync_off", "Switch sync on first.", 409)
    runner.trigger(user.id)
    return _status(session, user, runner)


def _drive(session: Session, user: User, http: httpx.Client):
    st = _need_connected(session, user)
    try:
        return st, cloud.make_drive(st, http)
    except GoogleError as e:
        raise _google_error(e)


@router.get("/devices")
def devices(session: Session = Depends(get_session), user: User = Depends(current_user), http: httpx.Client = Depends(get_google_http)):
    st, drive = _drive(session, user, http)
    try:
        return cloud.list_devices(drive, st)
    except GoogleError as e:
        raise _google_error(e)


@router.delete("/devices/{device_id}")
def forget_device(device_id: str, session: Session = Depends(get_session), user: User = Depends(current_user), http: httpx.Client = Depends(get_google_http)):
    st, drive = _drive(session, user, http)
    try:
        cloud.forget_device(drive, st, device_id)
        return cloud.list_devices(drive, st)
    except GoogleError as e:
        raise _google_error(e)


@router.get("/backups")
def backups(session: Session = Depends(get_session), user: User = Depends(current_user), http: httpx.Client = Depends(get_google_http)):
    _, drive = _drive(session, user, http)
    try:
        return cloud.list_backups(drive)
    except GoogleError as e:
        raise _google_error(e)


@router.post("/backups", status_code=201)
def back_up_now(session: Session = Depends(get_session), user: User = Depends(current_user), http: httpx.Client = Depends(get_google_http)):
    _, drive = _drive(session, user, http)
    try:
        return cloud.create_backup(session, user, drive, auto=False)
    except GoogleError as e:
        raise _google_error(e)


@router.post("/backups/{file_id}/restore")
def restore_backup(
    file_id: str, session: Session = Depends(get_session), user: User = Depends(current_user), http: httpx.Client = Depends(get_google_http),
    runner: SyncRunner = Depends(get_sync_runner),
):
    """Replaces this account's data with the backup (what is here is saved in the data folder first); a full sync round follows."""
    _, drive = _drive(session, user, http)
    try:
        out = cloud.restore_from_drive(session, user, drive, file_id)
    except GoogleError as e:
        raise _google_error(e)
    out.pop("lyrics_to_fetch", None)
    runner.trigger(user.id)
    return out


@router.get("/storage")
def storage(session: Session = Depends(get_session), user: User = Depends(current_user), http: httpx.Client = Depends(get_google_http)):
    """Drive's storage and how much of it Chorus uses (audio apart): for the meter in the Audio files card."""
    _, drive = _drive(session, user, http)
    try:
        return cloud.storage(drive)
    except GoogleError as e:
        raise _google_error(e)


@router.delete("/audio")
def remove_audio(session: Session = Depends(get_session), user: User = Depends(current_user), http: httpx.Client = Depends(get_google_http)):
    """Deletes the audio files Chorus put in Drive and turns "Sync audio files" off (the UI asks first)."""
    _, drive = _drive(session, user, http)
    try:
        return cloud.remove_audio(session, user, drive)
    except GoogleError as e:
        raise _google_error(e)
