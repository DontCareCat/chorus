"""A stand-in for Google's sign-in and Drive so the browser checks never touch Google.

    python3 fake-drive.py 18300       then start the backend with
        GOOGLE_CLIENT_ID=fake GOOGLE_CLIENT_SECRET=fake GOOGLE_OAUTH_BASE=http://127.0.0.1:18300 GOOGLE_DRIVE_BASE=http://127.0.0.1:18300

Signing in is approved after two polls (about a second). The device list, uploaded files and a few switches can be read and set over
/fake/* (see below), so a check can play "another device" by putting a state file into the Drive.
    GET  /fake/files            the files (name, appProperties, size)
    GET  /fake/last-auth        the query of the last sign-in popup request (PKCE challenge, scope, redirect_uri)
    GET  /fake/raw?name=..      one file's bytes
    POST /fake/put?name=..&kind=device&deviceId=..   body = file bytes: a file as another device would upload it
    POST /fake/set?offline=1&quota_full=0&approve_after=2    knobs
    POST /fake/revoke           the person removes the app's access
"""
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend" / "tests"))
from fake_drive import FakeGoogle, Interrupted  # noqa: E402

google = FakeGoogle()


class Handler(BaseHTTPRequestHandler):
    def _go(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        u = urlparse(self.path)
        if u.path.startswith("/fake/"):
            return self._fake(u, body)
        if google.offline:
            self.connection.close()
            return
        try:
            status, headers, data = google.handle(self.command, f"http://{self.headers['Host']}{self.path}", dict(self.headers), body)
        except Interrupted:
            self.connection.close()
            return
        self._send(status, headers, data)

    def _send(self, status, headers, data):
        self.send_response(status)
        for k, v in headers.items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _fake(self, u, body):
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        if u.path == "/fake/files":
            out = [{"id": f["id"], "name": f["name"], "appProperties": f["appProperties"], "size": len(f["content"]), "mimeType": f.get("mimeType", ""), "parents": f.get("parents", [])} for f in google.files.values()]
            return self._send(200, {"Content-Type": "application/json"}, json.dumps(out).encode())
        if u.path == "/fake/last-auth":
            return self._send(200, {"Content-Type": "application/json"}, json.dumps(google.last_auth).encode())
        if u.path == "/fake/raw":  # a file's bytes as text (latin-1), to look at what is stored
            f = next(f for f in google.files.values() if f["name"] == q["name"])
            return self._send(200, {"Content-Type": "text/plain; charset=latin-1"}, f["content"])
        if u.path == "/fake/put":
            props = {k: v for k, v in q.items() if k != "name"}
            google._store(None, {"name": q["name"], "parents": ["appDataFolder"], "appProperties": props}, body)
        if u.path == "/fake/set":
            for k, v in q.items():
                setattr(google, k, int(v) if k in ("approve_after", "fail_put_after") else v not in ("0", "", "false"))
        if u.path == "/fake/revoke":
            google.revoke_refresh_tokens()
        return self._send(200, {"Content-Type": "application/json"}, b"{}")

    do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = _go

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1]) if len(sys.argv) > 1 else 18300), Handler).serve_forever()
