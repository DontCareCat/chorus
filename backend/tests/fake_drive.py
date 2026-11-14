"""An in-memory stand-in for Google's device-flow sign-in and the Drive endpoints sync uses (appDataFolder only).

In tests: `FakeGoogle().transport()` is an httpx MockTransport. For the browser checks: frontend/e2e/fake-drive.py serves the same
object over HTTP (start the backend with GOOGLE_OAUTH_BASE and GOOGLE_DRIVE_BASE pointing at it).

Knobs: `approve_after` (token polls that say "pending" before the person's approval arrives), `slow_down_first`, `deny`, `expire`,
`offline` (every request fails to connect), `fail_next` (a list of (status, reason) answered before real work), `quota_full`
(uploads answer storageQuotaExceeded), `revoke_refresh_tokens()` (the person removed the app's access).
"""
import base64
import hashlib
import json
import re
import threading
from urllib.parse import parse_qs, urlparse

EMAIL = "ye@example.test"


def _id_token(email: str) -> str:
    part = base64.urlsafe_b64encode(json.dumps({"email": email}).encode()).decode().rstrip("=")
    return f"x.{part}.y"


class Tokens(dict):
    """Refresh tokens by the client that was given them: Google refuses a refresh with another client's id (set-like for the tests' convenience)."""

    def add(self, token: str, client: str | None = None) -> None:
        self[token] = client  # None = whichever client asks (a token a test made up)

    def discard(self, token: str) -> None:
        self.pop(token, None)


class Interrupted(Exception):
    """The connection broke in the middle of a request (nothing is answered)."""


class FakeGoogle:
    def __init__(self, email: str = EMAIL):
        self.email = email
        self.files: dict[str, dict] = {}
        self.approve_after, self.slow_down_first, self.deny, self.expire, self.offline, self.quota_full = 2, False, False, False, False, False
        self.fail_next: list[tuple[int, str]] = []
        self.short_accept = False
        self.put_bytes, self.fail_put_after = 0, None  # `fail_put_after`: the upload breaks (a dropped connection) once this many bytes have been sent in all
        self.quota = {"limit": "16106127360", "usage": "1048576"}
        self.codes: dict[str, dict] = {}
        self.auth_codes: dict[str, dict] = {}
        self.last_auth: dict = {}
        self.refresh_tokens = Tokens()
        self.access_tokens: set[str] = set()
        self.revoked: list[str] = []
        self.sessions: dict[str, dict] = {}
        self.requests: list[str] = []
        self._n = 0
        self._lock = threading.Lock()

    # ----- helpers
    def _next(self, prefix: str) -> str:
        self._n += 1
        return f"{prefix}{self._n}"

    def _time(self) -> str:
        return f"2026-11-14T12:{(self._n // 60) % 60:02d}:{self._n % 60:02d}.000Z"

    def revoke_refresh_tokens(self) -> None:
        self.refresh_tokens.clear()

    def named(self, prefix: str) -> list[dict]:
        return [f for f in self.files.values() if f["name"].startswith(prefix)]

    def _err(self, status: int, reason: str = "", error: str = ""):
        body = {"error": {"code": status, "errors": [{"reason": reason}]}} if not error else {"error": error}
        return status, {"Content-Type": "application/json"}, json.dumps(body).encode()

    def _json(self, body, status: int = 200, headers: dict | None = None):
        return status, {"Content-Type": "application/json", **(headers or {})}, json.dumps(body).encode()

    # ----- entry point
    def handle(self, method: str, url: str, headers: dict, body: bytes):
        with self._lock:
            u = urlparse(url)
            self.requests.append(f"{method} {u.path}")
            if u.path.startswith("/device") or u.path in ("/token", "/revoke") or u.path == "/o/oauth2/v2/auth":
                return self._oauth(method, u, body)
            return self._drive(method, u, {k.lower(): v for k, v in headers.items()}, body)

    def transport(self) -> "httpx.MockTransport":
        import httpx  # (only the tests need it: the browser checks run this file with a plain python3)

        def handler(request: httpx.Request) -> httpx.Response:
            if self.offline:
                raise httpx.ConnectError("offline", request=request)
            import httpx as _httpx

            try:
                status, headers, body = self.handle(request.method, str(request.url), dict(request.headers), request.content)
            except Interrupted as e:
                raise _httpx.ReadError(str(e), request=request) from e
            return httpx.Response(status, headers=headers, content=body)

        return httpx.MockTransport(handler)

    def client(self) -> "httpx.Client":
        import httpx

        return httpx.Client(transport=self.transport())

    # ----- OAuth
    def _oauth(self, method, u, body):
        form = {k: v[0] for k, v in parse_qs(body.decode()).items()}
        if u.path == "/o/oauth2/v2/auth":  # the popup: the person is signed in and says yes (or no) at once, and Google sends them back
            q = {k: v[0] for k, v in parse_qs(u.query).items()}
            back = q["redirect_uri"] + ("&" if "?" in q["redirect_uri"] else "?")
            if self.deny:
                return 302, {"Location": f"{back}error=access_denied&state={q['state']}"}, b""
            code = self._next("code")
            self.auth_codes[code] = {"challenge": q["code_challenge"], "redirect_uri": q["redirect_uri"], "scope": q["scope"]}
            self.last_auth = q
            return 302, {"Location": f"{back}code={code}&state={q['state']}"}, b""
        if form.get("grant_type") == "authorization_code":
            c = self.auth_codes.pop(form.get("code", ""), None)
            verifier = form.get("code_verifier", "")
            challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
            if c is None or c["challenge"] != challenge or c["redirect_uri"] != form.get("redirect_uri"):
                return self._err(400, error="invalid_grant")
            refresh = self._next("refresh")
            self.refresh_tokens.add(refresh, form.get("client_id"))
            return self._json({"access_token": self._access(), "expires_in": 3600, "refresh_token": refresh, "id_token": _id_token(self.email), "scope": c["scope"]})
        if u.path == "/device/code":
            code = self._next("dev")
            self.codes[code] = {"polls": 0, "user_code": f"ABCD-{self._n:04d}"}
            return self._json({"device_code": code, "user_code": self.codes[code]["user_code"], "verification_url": "https://www.google.com/device", "expires_in": 1800, "interval": 1})
        if u.path == "/revoke":
            owner = self.refresh_tokens.get(form.get("token", ""))
            self.revoked.append(form.get("token", ""))
            if owner is None or owner == form.get("client_id"):
                self.refresh_tokens.discard(form.get("token", ""))
            return self._json({})
        if form.get("grant_type") == "refresh_token":
            tok = form.get("refresh_token")
            if tok not in self.refresh_tokens:
                return self._err(400, error="invalid_grant")
            owner = self.refresh_tokens[tok]
            if owner is not None and owner != form.get("client_id"):  # a token belongs to the client that was given it
                return self._err(401, error="unauthorized_client")
            return self._json({"access_token": self._access(), "expires_in": 3600})
        c = self.codes.get(form.get("device_code", ""))
        if c is None or self.expire:
            return self._err(400, error="expired_token")
        if self.deny:
            return self._err(400, error="access_denied")
        c["polls"] += 1
        if self.slow_down_first and c["polls"] == 1:
            return self._err(400, error="slow_down")
        if c["polls"] <= self.approve_after:
            return self._err(428, error="authorization_pending")
        refresh = self._next("refresh")
        self.refresh_tokens.add(refresh, form.get("client_id"))
        return self._json({"access_token": self._access(), "expires_in": 3600, "refresh_token": refresh, "id_token": _id_token(self.email), "scope": "x"})

    def _access(self) -> str:
        token = self._next("access")
        self.access_tokens.add(token)
        return token

    # ----- Drive
    def _drive(self, method, u, headers, body):
        if self.fail_next:
            status, reason = self.fail_next.pop(0)
            return self._err(status, reason)
        token = headers.get("authorization", "").removeprefix("Bearer ")
        if token not in self.access_tokens:
            return self._err(401, "authError")
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        path = u.path
        if path == "/drive/v3/about":
            return self._json({"storageQuota": self.quota})
        if path == "/drive/v3/files" and method == "GET":
            space = q.get("spaces", "appDataFolder")  # the hidden app folder, or the person's own Drive (where the visible "Chorus" folder and its files are)
            found = [self._meta(f, q.get("fields")) for f in self.files.values() if self._in_space(f, space) and self._match(f, q.get("q", ""))]
            return self._json({"files": found})
        if path == "/drive/v3/files" and method == "POST":  # a folder
            meta = json.loads(body or b"{}")
            f = self._store(None, {"name": meta["name"], "parents": [], "appProperties": meta.get("appProperties", {})}, b"")
            self.files[f["id"]]["mimeType"] = meta.get("mimeType", "")
            return self._json({"id": f["id"], "name": f["name"]})
        if path == "/upload/drive/v3/files" and method == "POST":
            if self.quota_full:
                return self._err(403, "storageQuotaExceeded")
            if q.get("uploadType") == "resumable":
                meta = json.loads(body or b"{}")
                sid = self._next("session")
                self.sessions[sid] = {"meta": meta, "data": b""}
                return 200, {"Location": f"http://{u.netloc}/upload/drive/v3/files/resumable/{sid}"}, b""
            meta, content = self._parse_multipart(headers.get("content-type", ""), body)
            return self._json(self._store(None, meta, content))
        m = re.fullmatch(r"/upload/drive/v3/files/resumable/(\w+)", path)
        if m and method == "PUT":
            s = self.sessions.get(m.group(1))
            if s is None:
                return self._err(404, "notFound")
            rng = headers["content-range"]
            total = int(rng.split("/")[1])
            if rng.startswith("bytes */"):  # where is the upload up to?
                if len(s["data"]) >= total:
                    del self.sessions[m.group(1)]
                    return self._json(self._store(None, s["meta"], s["data"]))
                return 308, ({"Range": f"bytes=0-{len(s['data']) - 1}"} if s["data"] else {}), b""
            start = int(rng.split(" ")[1].split("-")[0])
            if start != len(s["data"]):
                return self._err(400, "badRequest")
            if self.short_accept:  # Drive keeps only half of each piece and says so in its Range header
                body = body[: max(1, len(body) // 2)]
            self.put_bytes += len(body)
            if self.fail_put_after is not None and self.put_bytes > self.fail_put_after:  # the connection broke after this much arrived
                s["data"] += body
                self.fail_put_after = None
                raise Interrupted("the upload connection broke")
            s["data"] += body
            if len(s["data"]) < total:
                return 308, {"Range": f"bytes=0-{len(s['data']) - 1}"}, b""
            del self.sessions[m.group(1)]
            return self._json(self._store(None, s["meta"], s["data"]))
        m = re.fullmatch(r"/upload/drive/v3/files/([\w-]+)", path)
        if m and method == "PATCH":
            if m.group(1) not in self.files:
                return self._err(404, "notFound")
            if self.quota_full:
                return self._err(403, "storageQuotaExceeded")
            meta, content = self._parse_multipart(headers.get("content-type", ""), body)
            return self._json(self._store(m.group(1), meta, content))
        m = re.fullmatch(r"/drive/v3/files/([\w-]+)", path)
        if m:
            f = self.files.get(m.group(1))
            if f is None:
                return self._err(404, "notFound")
            if method == "DELETE":
                del self.files[m.group(1)]
                return 204, {}, b""
            if q.get("alt") == "media":
                return 200, {"Content-Type": f.get("mime", "application/octet-stream")}, f["content"]
            return self._json(self._meta(f, q.get("fields")))
        return self._err(404, "notFound")

    def _store(self, file_id, meta, content):
        file_id = file_id or self._next("file")
        old = self.files.get(file_id, {})
        self._n += 1
        self.files[file_id] = {
            "id": file_id, "name": meta.get("name", old.get("name", "")), "parents": meta.get("parents", old.get("parents", [])),
            "appProperties": meta.get("appProperties", old.get("appProperties", {})), "content": content, "modifiedTime": self._time(), "mime": "application/octet-stream",
        }
        return self._meta(self.files[file_id], None)

    @staticmethod
    def _in_space(f, space: str) -> bool:
        in_app = "appDataFolder" in f.get("parents", [])
        return in_app if space == "appDataFolder" else not in_app

    @staticmethod
    def _meta(f, fields):
        return {"id": f["id"], "name": f["name"], "modifiedTime": f["modifiedTime"], "size": str(len(f["content"])), "appProperties": f["appProperties"]}

    @staticmethod
    def _match(f, q: str) -> bool:
        for term in re.split(r"\s+and\s+(?![^{]*\})", q):
            term = term.strip()
            if not term or term == "trashed = false" or term == "'appDataFolder' in parents":
                continue
            m = re.fullmatch(r"'([\w-]+)' in parents", term)
            if m:
                if m.group(1) not in f.get("parents", []):
                    return False
                continue
            m = re.fullmatch(r"mimeType = '(.*)'", term)
            if m:
                if f.get("mimeType") != m.group(1):
                    return False
                continue
            m = re.fullmatch(r"name = '(.*)'", term)
            if m:
                if f["name"] != m.group(1):
                    return False
                continue
            m = re.fullmatch(r"name contains '(.*)'", term)
            if m:
                if m.group(1) not in f["name"]:
                    return False
                continue
            m = re.fullmatch(r"appProperties has \{ key='(\w+)' and value='(.*)' \}", term)
            if m:
                if f["appProperties"].get(m.group(1)) != m.group(2):
                    return False
                continue
            raise AssertionError(f"the fake Drive does not understand the query term {term!r}")
        return True

    @staticmethod
    def _parse_multipart(content_type: str, body: bytes):
        boundary = content_type.split("boundary=")[1].encode()
        parts = [p for p in body.split(b"--" + boundary) if p.strip(b"-\r\n")]
        out = []
        for p in parts:
            head, _, data = p.lstrip(b"\r\n").partition(b"\r\n\r\n")
            out.append(data[:-2] if data.endswith(b"\r\n") else data)
        return (json.loads(out[0]) if out[0].strip() else {}), out[1]
