"""Google sign-in (OAuth 2.0 device flow) and the Drive REST calls sync needs, over httpx. No Google libraries.

Scopes: drive.appdata (a hidden app folder, a non-sensitive scope), openid and email (to show which account is connected).
"""
import base64
import hashlib
import json
import secrets
from urllib.parse import urlencode
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass

import httpx

SCOPES = "https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/drive.file openid email"  # appdata: state and backups (hidden, encrypted); file: the visible "Chorus" folder of music files
FOLDER = "appDataFolder"
JSON_MIME = "application/json"
FOLDER_MIME = "application/vnd.google-apps.folder"
GZIP_MIME = "application/gzip"
RESUMABLE_CHUNK = 8 * 1024 * 1024


class GoogleError(Exception):
    """Base of everything that can go wrong talking to Google. `kind` is what the status line says (offline | auth | quota | unreachable | error)."""

    kind = "error"


class Offline(GoogleError):
    kind = "offline"


class AuthError(GoogleError):
    kind = "auth"  # the refresh token was revoked or has expired: the person signs in again


class QuotaExceeded(GoogleError):
    kind = "quota"


class Unreachable(GoogleError):
    kind = "unreachable"  # Google answers with errors, again and again


class DriveError(GoogleError):
    pass


# ---------- device flow ----------
class FlowPending(Exception):
    pass


class FlowSlowDown(Exception):
    pass


class FlowExpired(Exception):
    pass


class FlowDenied(Exception):
    pass


@dataclass
class DeviceCode:
    device_code: str
    user_code: str
    verification_url: str
    expires_in: int
    interval: int


@dataclass
class Tokens:
    access_token: str
    expires_in: int
    refresh_token: str | None = None
    email: str | None = None


def email_of(id_token: str | None) -> str | None:
    """The email claim of an id token. It came straight from Google over TLS, so it is read, not verified."""
    try:
        payload = id_token.split(".")[1]  # type: ignore[union-attr]
        return json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4))).get("email")
    except (AttributeError, IndexError, ValueError):
        return None


class OAuth:
    def __init__(self, base: str, client_id: str, client_secret: str, http: httpx.Client | None = None):
        self.base, self.client_id, self.client_secret = base.rstrip("/"), client_id, client_secret
        self.http = http or httpx.Client(timeout=20)

    def _post(self, path: str, data: dict) -> httpx.Response:
        try:
            return self.http.post(f"{self.base}{path}", data={"client_id": self.client_id, "client_secret": self.client_secret, **data})
        except httpx.TransportError as e:
            raise Offline(str(e)) from e

    def start(self) -> DeviceCode:
        r = self._post("/device/code", {"scope": SCOPES})
        if r.status_code != 200:
            raise DriveError(f"Google did not start the sign-in (HTTP {r.status_code}).")
        b = r.json()
        return DeviceCode(b["device_code"], b["user_code"], b.get("verification_url") or b.get("verification_uri", "https://www.google.com/device"), int(b.get("expires_in", 1800)), int(b.get("interval", 5)))

    def poll(self, device_code: str) -> Tokens:
        """One token request: Tokens when the person approved; FlowPending / FlowSlowDown / FlowExpired / FlowDenied otherwise."""
        r = self._post("/token", {"device_code": device_code, "grant_type": "urn:ietf:params:oauth:grant-type:device_code"})
        b = r.json() if r.content else {}
        if r.status_code == 200:
            return Tokens(b["access_token"], int(b.get("expires_in", 3600)), b.get("refresh_token"), email_of(b.get("id_token")))
        error = b.get("error")
        if error == "authorization_pending":
            raise FlowPending
        if error == "slow_down":
            raise FlowSlowDown
        if error == "access_denied":
            raise FlowDenied
        if error in ("expired_token", "invalid_grant"):
            raise FlowExpired
        raise DriveError(f"Google refused the sign-in ({error or r.status_code}).")

    # ----- the popup (authorization code with PKCE; a "Web application" client)
    @staticmethod
    def new_pkce() -> tuple[str, str]:
        verifier = secrets.token_urlsafe(64)
        return verifier, base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")

    def auth_url(self, auth_base: str, redirect_uri: str, state: str, challenge: str) -> str:
        q = {
            "client_id": self.client_id, "redirect_uri": redirect_uri, "response_type": "code", "scope": SCOPES, "access_type": "offline", "prompt": "consent",
            "state": state, "code_challenge": challenge, "code_challenge_method": "S256",
        }
        return f"{auth_base.rstrip('/')}/o/oauth2/v2/auth?{urlencode(q)}"

    def exchange(self, code: str, redirect_uri: str, verifier: str) -> Tokens:
        r = self._post("/token", {"code": code, "redirect_uri": redirect_uri, "grant_type": "authorization_code", "code_verifier": verifier})
        b = r.json() if r.content else {}
        if r.status_code != 200:
            raise DriveError(f"Google refused the sign-in ({b.get('error') or r.status_code}).")
        return Tokens(b["access_token"], int(b.get("expires_in", 3600)), b.get("refresh_token"), email_of(b.get("id_token")))

    def refresh(self, refresh_token: str) -> Tokens:
        r = self._post("/token", {"refresh_token": refresh_token, "grant_type": "refresh_token"})
        b = r.json() if r.content else {}
        if r.status_code == 200:
            return Tokens(b["access_token"], int(b.get("expires_in", 3600)))
        if b.get("error") == "invalid_grant" or r.status_code in (400, 401):
            raise AuthError("Google Drive needs you to sign in again.")
        raise Unreachable(f"Google answered HTTP {r.status_code}.")

    def revoke(self, token: str) -> None:
        try:
            self.http.post(f"{self.base}/revoke", data={"token": token, "client_id": self.client_id, "client_secret": self.client_secret})
        except httpx.TransportError:
            pass  # the token is forgotten here either way


# ---------- Drive ----------
class Drive:
    """Files of the app's hidden folder. Rate limits and 5xx are retried with a growing pause (1 s doubling to 5 min, `attempts` tries);
    no network is `Offline`, a full Drive is `QuotaExceeded`, a refused token is `AuthError`."""

    def __init__(
        self, base: str, token: Callable[[], str], http: httpx.Client | None = None, attempts: int = 6, sleep: Callable[[float], None] = time.sleep,
    ):
        self.base, self._token, self.attempts, self.sleep = base.rstrip("/"), token, attempts, sleep
        self.http = http or httpx.Client(timeout=60)

    def _request(self, method: str, url: str, **kw) -> httpx.Response:
        pause = 1.0
        reauth = True
        extra = kw.pop("headers", {})
        for attempt in range(self.attempts):
            try:
                r = self.http.request(method, url, headers={"Authorization": f"Bearer {self._token()}", **extra}, **kw)
            except httpx.TransportError as e:
                raise Offline(str(e)) from e
            if r.status_code == 401 and reauth:
                reauth = False  # the access token ran out: ask for a new one once
                self.invalidate()
                continue
            if r.status_code == 401:
                raise AuthError("Google Drive needs you to sign in again.")
            reason = self._reason(r)
            if r.status_code == 403 and reason == "storageQuotaExceeded":
                raise QuotaExceeded("Google Drive is full.")
            retry = r.status_code >= 500 or r.status_code == 429 or (r.status_code == 403 and reason in ("rateLimitExceeded", "userRateLimitExceeded", "backendError"))
            if retry and attempt + 1 < self.attempts:
                self.sleep(pause)
                pause = min(pause * 2, 300)
                continue
            if retry:
                raise Unreachable(f"Google Drive keeps answering HTTP {r.status_code}.")
            if r.status_code == 403:
                raise AuthError("Google Drive refused access. Sign in again.") if reason in ("insufficientPermissions", "forbidden") else DriveError(f"Google Drive refused the request ({reason}).")
            if r.status_code >= 400:
                raise DriveError(f"Google Drive answered HTTP {r.status_code}.")
            return r
        raise AuthError("Google Drive needs you to sign in again.")

    def invalidate(self) -> None:
        inv = getattr(self._token, "invalidate", None)
        if inv:
            inv()

    @staticmethod
    def _reason(r: httpx.Response) -> str:
        try:
            return r.json()["error"]["errors"][0]["reason"]
        except (ValueError, KeyError, IndexError, TypeError):
            return ""

    def list(self, q: str, fields: str = "id,name,modifiedTime,size,appProperties", spaces: str = FOLDER) -> list[dict]:
        """`spaces`: the hidden app folder (default) or "drive" (the person's own Drive, where the visible "Chorus" folder is)."""
        out: list[dict] = []
        page = None
        while True:
            params = {"spaces": spaces, "q": q, "fields": f"nextPageToken,files({fields})", "pageSize": 1000, **({"pageToken": page} if page else {})}
            b = self._request("GET", f"{self.base}/drive/v3/files", params=params).json()
            out += b.get("files", [])
            page = b.get("nextPageToken")
            if not page:
                return out

    def get_media(self, file_id: str) -> bytes:
        return self._request("GET", f"{self.base}/drive/v3/files/{file_id}", params={"alt": "media"}).content

    @staticmethod
    def _multipart(meta: dict, content: bytes, mime: str) -> tuple[bytes, str]:
        boundary = "chorus" + base64.b16encode(json.dumps(meta).encode()[:8]).decode().lower() + "x"
        body = (f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{json.dumps(meta)}\r\n--{boundary}\r\nContent-Type: {mime}\r\n\r\n").encode() + content + f"\r\n--{boundary}--".encode()
        return body, f"multipart/related; boundary={boundary}"

    def create(self, name: str, content: bytes, app_properties: dict[str, str], mime: str = GZIP_MIME) -> dict:
        body, ctype = self._multipart({"name": name, "parents": [FOLDER], "appProperties": app_properties}, content, mime)
        return self._request("POST", f"{self.base}/upload/drive/v3/files", params={"uploadType": "multipart", "fields": "id,name,modifiedTime,size,appProperties"}, content=body, headers={"Content-Type": ctype}).json()

    def update(self, file_id: str, content: bytes, app_properties: dict[str, str] | None = None, mime: str = GZIP_MIME) -> dict:
        body, ctype = self._multipart({"appProperties": app_properties} if app_properties else {}, content, mime)
        return self._request("PATCH", f"{self.base}/upload/drive/v3/files/{file_id}", params={"uploadType": "multipart", "fields": "id,name,modifiedTime,size,appProperties"}, content=body, headers={"Content-Type": ctype}).json()

    def delete(self, file_id: str) -> None:
        self._request("DELETE", f"{self.base}/drive/v3/files/{file_id}")

    def quota(self) -> dict:
        """{limit, usage} in bytes (limit is None on unlimited plans)."""
        q = self._request("GET", f"{self.base}/drive/v3/about", params={"fields": "storageQuota"}).json().get("storageQuota", {})
        return {"limit": int(q["limit"]) if q.get("limit") else None, "usage": int(q.get("usage", 0))}

    def create_folder(self, name: str, app_properties: dict[str, str]) -> dict:
        """A folder in the person's Drive (the visible "Chorus" folder)."""
        return self._request("POST", f"{self.base}/drive/v3/files", params={"fields": "id,name"}, json={"name": name, "mimeType": FOLDER_MIME, "appProperties": app_properties}).json()

    def resumable_start(self, name: str, size: int, app_properties: dict[str, str], parent: str, mime: str = "application/octet-stream") -> str:
        """Opens an upload session (a visible file in `parent`) and returns its address; the pieces go to it with resumable_put."""
        r = self._request(
            "POST", f"{self.base}/upload/drive/v3/files", params={"uploadType": "resumable", "fields": "id,name,modifiedTime,size,appProperties"},
            json={"name": name, "parents": [parent], "appProperties": app_properties}, headers={"X-Upload-Content-Type": mime, "X-Upload-Content-Length": str(size)},
        )
        return r.headers["Location"]

    def resumable_offset(self, url: str, size: int) -> int | dict:
        """How much of the file the session already has (to go on after an interruption): a byte count, or the finished file's metadata."""
        r = self._request("PUT", url, headers={"Content-Range": f"bytes */{size}"})
        if r.status_code in (200, 201):
            return r.json()
        return self._received(r)

    def resumable_put(self, url: str, offset: int, piece: bytes, size: int, mime: str = "application/octet-stream") -> dict | int:
        """Sends one piece. The finished file's metadata comes back with the last one; otherwise the offset the session now has (Drive's `Range` header: it
        may have kept less than was sent, and the next piece must start there)."""
        r = self._request("PUT", url, content=piece, headers={"Content-Range": f"bytes {offset}-{offset + len(piece) - 1}/{size}", "Content-Type": mime})
        if r.status_code in (200, 201):
            return r.json()
        return self._received(r)

    @staticmethod
    def _received(r: httpx.Response) -> int:
        got = r.headers.get("Range", "")
        return int(got.split("-")[1]) + 1 if got.startswith("bytes=") else 0

    def resumable_upload(self, name: str, chunks: Iterable[bytes], size: int, app_properties: dict[str, str], mime: str = "application/octet-stream", parent: str = FOLDER) -> dict:
        """Upload a whole file in pieces (the simple form: no resuming)."""
        url = self.resumable_start(name, size, app_properties, parent, mime)
        offset, last = 0, None
        for piece in chunks:
            last = self.resumable_put(url, offset, piece, size, mime)
            offset += len(piece)
        if not isinstance(last, dict):
            raise DriveError("The upload did not finish.")
        return last

    def stream_media(self, file_id: str, piece: int = 1024 * 1024) -> Iterable[bytes]:
        """A file's bytes in pieces (audio is too big to hold at once)."""
        pause, token_tries = 1.0, 0
        for attempt in range(self.attempts):
            try:
                with self.http.stream("GET", f"{self.base}/drive/v3/files/{file_id}", params={"alt": "media"}, headers={"Authorization": f"Bearer {self._token()}"}) as r:
                    if r.status_code == 401 and token_tries == 0:
                        token_tries += 1
                        self.invalidate()
                        continue
                    if r.status_code >= 500 or r.status_code == 429:
                        if attempt + 1 < self.attempts:
                            self.sleep(pause)
                            pause = min(pause * 2, 300)
                            continue
                        raise Unreachable(f"Google Drive keeps answering HTTP {r.status_code}.")
                    if r.status_code == 401:
                        raise AuthError("Google Drive needs you to sign in again.")
                    if r.status_code >= 400:
                        raise DriveError(f"Google Drive answered HTTP {r.status_code}.")
                    yield from r.iter_bytes(piece)
                    return
            except httpx.TransportError as e:
                raise Offline(str(e)) from e
