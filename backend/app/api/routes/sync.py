import html
import ipaddress
import json
import threading
import time
from secrets import token_urlsafe

import httpx
from fastapi import APIRouter, Depends, Request
from fastapi.responses import HTMLResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.deps import current_user, get_google_http, get_sync_runner
from app.core.config import settings as env
from app.core.errors import AppError
from app.db.database import get_session
from app.db.models import SyncState, User
from app.services.sync import cloud, secrets
from app.services.sync.google import AuthError, DeviceCode, FlowDenied, FlowExpired, FlowPending, FlowSlowDown, GoogleError, OAuth
from app.services.sync.runner import SyncRunner

router = APIRouter(prefix="/api/sync", tags=["sync"], dependencies=[Depends(current_user)])

_flows: dict[int, dict] = {}  # device-code sign-ins under way, by Chorus account (in memory: a restart just starts the sign-in again)
_popups: dict[str, dict] = {}  # popup sign-ins under way, by the `state` Google sends back
POPUP_MINUTES = 10
_lock = threading.Lock()  # the sign-in dicts are touched by several request threads at once


class SyncSettingsIn(BaseModel):
    enabled: bool | None = None
    audio_enabled: bool | None = None
    backups_enabled: bool | None = None
    backups_keep: int | None = Field(None, ge=1, le=50)
    device_name: str | None = Field(None, min_length=1, max_length=100)
    audio_cellular: bool | None = None  # may audio use mobile data: it means something on a phone, and is stored here for completeness


class PasswordIn(BaseModel):
    password: str = Field(max_length=200)


class PasswordChangeIn(BaseModel):
    current: str = Field(max_length=200)
    new: str = Field(max_length=200)


def available() -> bool:
    return bool(env.google_client_id or env.google_web_client_id)


def _scheme(request: Request) -> str:
    return request.headers.get("x-forwarded-proto") or request.url.scheme


def popup_ok(request: Request) -> bool:
    """Google accepts a redirect to localhost, and to an https host name, but not to a bare IP address or plain http."""
    host = request.url.hostname or ""
    if host in ("localhost", "127.0.0.1", "::1"):
        return True
    try:
        ipaddress.ip_address(host)
        return False
    except ValueError:
        return _scheme(request) == "https"


def connect_mode(request: Request) -> str | None:
    """How the person signs in from this page: a Google popup when the address allows it (and a Web client is configured), else the code at google.com/device."""
    if env.google_web_client_id and popup_ok(request):
        return "popup"
    return "code" if env.google_client_id else None


def redirect_uri(request: Request) -> str:
    return f"{_scheme(request)}://{request.headers.get('host') or request.url.netloc}/api/sync/oauth/callback"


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


def _pending_popup(user_id: int) -> bool:
    now = time.monotonic()
    with _lock:
        for k in [k for k, v in _popups.items() if v["expires"] < now]:
            del _popups[k]
        return any(v["user_id"] == user_id for v in _popups.values())


def _status(session: Session, user: User, runner: SyncRunner, request: Request | None = None) -> dict:
    st = cloud.get_state(session, user)
    is_connected = cloud.connected(st)
    err = cloud.error_of(st) if is_connected else None
    key_step = st.key_state if is_connected and st.key_state in ("set", "enter") else None
    if not is_connected:
        state = "disconnected"
    elif key_step or st.key_state == "check":
        state = "password"  # the sync password is chosen or typed first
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
        "audio_cellular": bool(st and st.audio_cellular), "audio_error": st.audio_error if st and is_connected else None,
        "audio": runner.progress[user.id].as_dict() if user.id in runner.progress else None, "backups_enabled": bool(st and st.backups_enabled), "backups_keep": st.backups_keep if st else 10,
        "key_step": key_step, "key_created_by": json.loads(st.key_info) if st and st.key_info and is_connected else None, "connect_mode": connect_mode(request) if request is not None else None, "oauth_pending": _pending_popup(user.id),
        "device_id": st.device_id if st else None, "device_name": st.device_name if st else None,
        "last_sync_at": st.last_sync_at if is_connected else None, "last_backup_at": st.last_backup_at if is_connected else None, "flow": _flow_view(user.id),
    }


def _flow_view(user_id: int) -> dict | None:
    with _lock:
        f = dict(_flows[user_id]) if user_id in _flows else None
    if f is None or time.monotonic() > f["expires"]:
        return None
    return {"user_code": f["user_code"], "verification_url": f["verification_url"], "expires_in": int(f["expires"] - time.monotonic())}


@router.get("/status")
def status(request: Request, session: Session = Depends(get_session), user: User = Depends(current_user), runner: SyncRunner = Depends(get_sync_runner)):
    return _status(session, user, runner, request)


@router.post("/connect")
def connect(user: User = Depends(current_user), http: httpx.Client = Depends(get_google_http)):
    """Starts Google's device sign-in: the person opens the address on any device and types the code."""
    _need_available()
    if not env.google_client_id:
        raise AppError("sync_unavailable", "The code sign-in is not set up on this server.", 404)
    _need_account(user)
    try:
        code: DeviceCode = cloud.oauth_client(http).start()
    except GoogleError as e:
        raise _google_error(e)
    with _lock:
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
    now = time.monotonic()
    with _lock:
        f = _flows.get(user.id)
        if f is None:
            return {"status": "none"}
        if now > f["expires"]:
            _flows.pop(user.id, None)
            return {"status": "expired"}
        if now < f["next_poll"]:
            return {"status": "pending"}
        f["next_poll"] = now + f["interval"]
        device_code = f["device_code"]
    try:
        tokens = cloud.oauth_client(http).poll(device_code)
    except FlowPending:
        return {"status": "pending"}
    except FlowSlowDown:
        with _lock:
            if user.id in _flows:
                _flows[user.id]["interval"] += 5
                _flows[user.id]["next_poll"] = now + _flows[user.id]["interval"]
        return {"status": "pending"}
    except FlowExpired:
        with _lock:
            _flows.pop(user.id, None)
        return {"status": "expired"}
    except FlowDenied:
        with _lock:
            _flows.pop(user.id, None)
        return {"status": "denied"}
    except GoogleError as e:
        raise _google_error(e)
    with _lock:
        _flows.pop(user.id, None)
    return _connected(session, user, tokens, runner, http, "device")


def _connected(session: Session, user: User, tokens, runner: SyncRunner, http: httpx.Client, kind: str) -> dict:
    """Google said yes (either way): keep the refresh token, find out where the sync password stands, and start syncing once it is settled."""
    if not tokens.refresh_token:
        raise AppError("sync_no_refresh_token", "Google did not allow Chorus to stay connected. Try again.", 502)
    first = not cloud.connected(cloud.get_state(session, user))
    st = cloud.ensure_state(session, user)
    st.refresh_token_enc, st.google_email, st.last_error, st.oauth_kind = secrets.encrypt(tokens.refresh_token), tokens.email, None, kind
    if first:
        st.enabled, st.backups_enabled = True, True
        st.key_state = "check"
    session.commit()
    try:
        cloud.check_key(session, user, cloud.make_drive(st, http))  # first device: choose a password; another one: type it
    except GoogleError:
        pass  # the next round looks again
    runner.refresh_enabled()
    runner.trigger(user.id)
    return {"status": "connected", "google_email": st.google_email}


@router.post("/oauth/start")
def oauth_start(request: Request, user: User = Depends(current_user)):
    """The popup sign-in: returns the Google address to open in a popup. Google sends the person back to /api/sync/oauth/callback."""
    _need_available()
    _need_account(user)
    if connect_mode(request) != "popup":
        raise AppError("popup_unavailable", "Signing in with a popup does not work at this address. Use the code instead.", 409)
    verifier, challenge = OAuth.new_pkce()
    state = token_urlsafe(24)
    with _lock:
        for k in [k for k, v in _popups.items() if v["user_id"] == user.id]:
            del _popups[k]
        _popups[state] = {"user_id": user.id, "verifier": verifier, "redirect_uri": redirect_uri(request), "expires": time.monotonic() + POPUP_MINUTES * 60}
    return {"url": cloud.oauth_client(None, web=True).auth_url(env.google_auth_base, redirect_uri(request), state, challenge)}


def _popup_page(kind: str, text: str) -> HTMLResponse:
    # the page in the popup tells the page that opened it, then closes itself
    return HTMLResponse(
        f"<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><title>Chorus</title>"
        f"<body style='font:16px/1.5 monospace;padding:24px'><p>{html.escape(text)}</p>"
        f"<script>try{{window.opener&&window.opener.postMessage({{chorusSync:{json.dumps(kind)}}},location.origin)}}catch(e){{}}setTimeout(function(){{window.close()}},400)</script></body>",
    )


@router.get("/oauth/callback")
def oauth_callback(
    state: str = "", code: str = "", error: str = "", session: Session = Depends(get_session), http: httpx.Client = Depends(get_google_http),
    runner: SyncRunner = Depends(get_sync_runner), me: User = Depends(current_user),
):
    with _lock:
        flow = _popups.get(state)
        if flow is not None and flow["user_id"] != me.id:
            return _popup_page("error", "This sign-in was started by somebody else. Close this window.")  # the state is not used up: it still belongs to the person who started it
        flow = _popups.pop(state, None)
    if flow is None or flow["expires"] < time.monotonic():
        return _popup_page("expired", "This sign-in has expired. Close this window and try again.")
    if error or not code:
        return _popup_page("denied", "Google Drive was not connected. You can close this window.")
    user = session.get(User, flow["user_id"])
    try:
        tokens = cloud.oauth_client(http, web=True).exchange(code, flow["redirect_uri"], flow["verifier"])
        _connected(session, user, tokens, runner, http, "web")
    except (GoogleError, AppError):
        return _popup_page("error", "Google Drive could not be connected. You can close this window and try again.")
    return _popup_page("connected", "Google Drive is connected. You can close this window.")


@router.post("/connect/cancel")
def cancel(user: User = Depends(current_user)):
    with _lock:
        _flows.pop(user.id, None)
        for k in [k for k, v in _popups.items() if v["user_id"] == user.id]:
            del _popups[k]
    return {"ok": True}


@router.post("/disconnect")
def disconnect(
    request: Request, session: Session = Depends(get_session), user: User = Depends(current_user), http: httpx.Client = Depends(get_google_http),
    runner: SyncRunner = Depends(get_sync_runner),
):
    """Revokes Google's access and forgets the token and the data key (connecting again asks for the sync password). Nothing local is touched, and nothing is deleted from Drive."""
    st = cloud.get_state(session, user)
    if st is not None and st.refresh_token_enc:
        token = secrets.decrypt(st.refresh_token_enc)
        if token and available():
            cloud.oauth_client(http, web=st.oauth_kind == "web").revoke(token)
    if st is not None:
        st.refresh_token_enc, st.google_email, st.enabled, st.last_pull, st.last_push_hash, st.last_error, st.last_sync_at = None, None, False, None, None, None, None
        st.data_key_enc, st.key_id, st.key_state = None, None, "check"
        session.commit()
    runner.refresh_enabled()
    runner.due.pop(user.id, None)
    return _status(session, user, runner, request)


@router.put("/settings")
def put_settings(request: Request, body: SyncSettingsIn, session: Session = Depends(get_session), user: User = Depends(current_user), runner: SyncRunner = Depends(get_sync_runner)):
    st = _need_connected(session, user)
    for key, value in body.model_dump(exclude_unset=True).items():
        if value is not None:
            setattr(st, key, value)
    session.commit()
    runner.refresh_enabled()
    if body.enabled or body.audio_enabled:
        runner.trigger(user.id)  # switching audio on starts the transfers at once
    return _status(session, user, runner, request)


@router.post("/sync-now", status_code=202)
def sync_now(request: Request, session: Session = Depends(get_session), user: User = Depends(current_user), runner: SyncRunner = Depends(get_sync_runner)):
    st = _need_connected(session, user)
    if not st.enabled:
        raise AppError("sync_off", "Switch sync on first.", 409)
    runner.trigger(user.id)
    return _status(session, user, runner, request)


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


@router.post("/key/set")
def key_set(
    request: Request, body: PasswordIn, session: Session = Depends(get_session), user: User = Depends(current_user), http: httpx.Client = Depends(get_google_http),
    runner: SyncRunner = Depends(get_sync_runner),
):
    """First device: the sync password the person chose protects the key of everything Chorus keeps in Drive."""
    _, drive = _drive(session, user, http)
    try:
        cloud.set_password(session, user, drive, body.password)
    except GoogleError as e:
        raise _google_error(e)
    runner.trigger(user.id)
    return _status(session, user, runner, request)


@router.post("/key/enter")
def key_enter(
    request: Request, body: PasswordIn, session: Session = Depends(get_session), user: User = Depends(current_user), http: httpx.Client = Depends(get_google_http),
    runner: SyncRunner = Depends(get_sync_runner),
):
    """Another device: the sync password opens the key. A wrong one is refused (422 wrong_sync_password)."""
    _, drive = _drive(session, user, http)
    try:
        cloud.enter_password(session, user, drive, body.password)
    except GoogleError as e:
        raise _google_error(e)
    runner.trigger(user.id)
    return _status(session, user, runner, request)


@router.post("/key/change")
def key_change(
    request: Request, body: PasswordChangeIn, session: Session = Depends(get_session), user: User = Depends(current_user), http: httpx.Client = Depends(get_google_http),
    runner: SyncRunner = Depends(get_sync_runner),
):
    """A new sync password for the same data: the key in Drive is wrapped again, nothing else changes."""
    _, drive = _drive(session, user, http)
    try:
        cloud.change_password(session, user, drive, body.current, body.new)
    except cloud.NeedsPassword:
        raise AppError("sync_needs_password", "Unlock sync with the sync password first.", 409)
    except GoogleError as e:
        raise _google_error(e)
    return _status(session, user, runner, request)


@router.post("/key/reset")
def key_reset(
    request: Request, session: Session = Depends(get_session), user: User = Depends(current_user), http: httpx.Client = Depends(get_google_http),
    runner: SyncRunner = Depends(get_sync_runner),
):
    """"Start over" after a forgotten password (the UI asks first): the cloud copy is deleted, this device's data is untouched and goes up under a new password."""
    _, drive = _drive(session, user, http)
    try:
        cloud.start_over(session, user, drive)
    except GoogleError as e:
        raise _google_error(e)
    return _status(session, user, runner, request)


@router.delete("/backups/{file_id}")
def delete_backup(file_id: str, session: Session = Depends(get_session), user: User = Depends(current_user), http: httpx.Client = Depends(get_google_http)):
    _, drive = _drive(session, user, http)
    try:
        cloud.delete_backup(drive, file_id)
        return cloud.list_backups(drive)
    except GoogleError as e:
        raise _google_error(e)


@router.get("/backups/{file_id}/download")
def download_backup(file_id: str, session: Session = Depends(get_session), user: User = Depends(current_user), http: httpx.Client = Depends(get_google_http)):
    """A backup in Drive as a plain file (decrypted): the same file "Save to file" makes."""
    _, drive = _drive(session, user, http)
    try:
        data = cloud.backup_bytes(session, user, drive, file_id)
    except GoogleError as e:
        raise _google_error(e)
    return Response(data, media_type="application/json", headers={"Content-Disposition": 'attachment; filename="chorus-backup.json"'})
