import json

import pytest
from sqlalchemy.orm import sessionmaker

from app.api.deps import get_google_http, get_sync_runner
from app.core.config import settings as env
from app.db.models import SyncState
from app.main import app
from app.services.sync import cloud, secrets
from app.services.sync.runner import SyncRunner
from tests.fake_drive import FakeGoogle
from tests.test_accounts import sign_up
from tests.test_api_games import make_wav, upload


@pytest.fixture
def drive_api(api, session, tmp_path, monkeypatch):
    """The API with Google replaced by the fake, a signed-in account and a runner that is ticked by hand."""
    monkeypatch.setattr(env, "media_dir", str(tmp_path / "data" / "media"))
    monkeypatch.setattr(env, "google_client_id", "cid")
    fake = FakeGoogle()
    fake.approve_after = 1
    factory = sessionmaker(bind=session.get_bind(), expire_on_commit=False)
    http = fake.client()
    runner = SyncRunner(factory, http=http, drive_options={"sleep": lambda s: None}, lrclib=lambda s: None, debounce=0)
    app.dependency_overrides[get_google_http] = lambda: http
    app.dependency_overrides[get_sync_runner] = lambda: runner
    assert sign_up(api).status_code == 201
    api.fake, api.runner = fake, runner
    return api


def connect(api):
    r = api.post("/api/sync/connect")
    assert r.status_code == 200, r.text
    api.runner.clock = lambda: 10**9  # past Google's polling interval
    from app.api.routes import sync

    for f in sync._flows.values():
        f["next_poll"] = 0
    return r.json()


def poll_until_connected(api):
    from app.api.routes import sync

    for _ in range(5):
        for f in sync._flows.values():
            f["next_poll"] = 0
        r = api.get("/api/sync/connect/poll").json()
        if r["status"] != "pending":
            return r
    raise AssertionError("never connected")


def key_set(api, password="a long enough password"):
    r = api.post("/api/sync/key/set", json={"password": password})
    assert r.status_code == 200, r.text
    return r.json()


def connected_and_keyed(api):
    connect(api)
    poll_until_connected(api)
    key_set(api)


def test_unavailable_without_a_google_client(api):
    s = api.get("/api/sync/status").json()
    assert s["available"] is False and s["connected"] is False
    r = api.post("/api/sync/connect")
    assert r.status_code == 404 and r.json()["error"]["code"] == "sync_unavailable"


def test_the_guest_cannot_connect(drive_api):
    api = drive_api
    api.post("/api/auth/logout")
    r = api.post("/api/sync/connect")
    assert r.status_code == 403 and r.json()["error"]["code"] == "guest_cannot_sync"
    assert api.get("/api/sync/status").json()["guest"] is True


def test_connect_flow_stores_an_encrypted_token_and_runs_a_round(drive_api):
    api = drive_api
    s = api.get("/api/sync/status").json()
    assert (s["available"], s["connected"], s["state"], s["guest"]) == (True, False, "disconnected", False)
    flow = connect(api)
    assert flow["user_code"].startswith("ABCD") and flow["verification_url"] == "https://www.google.com/device" and flow["expires_in"] > 0
    assert api.get("/api/sync/status").json()["flow"]["user_code"] == flow["user_code"]
    assert api.get("/api/sync/connect/poll").json()["status"] == "pending"  # (inside Google's interval: not even asked)
    r = poll_until_connected(api)
    assert r == {"status": "connected", "google_email": "ye@example.test"}
    s = api.get("/api/sync/status").json()
    assert s["connected"] and s["google_email"] == "ye@example.test" and s["enabled"] and s["backups_enabled"] and s["state"] == "password" and s["key_step"] == "set" and s["flow"] is None
    api.runner.tick()
    assert api.get("/api/sync/status").json()["key_step"] == "set" and api.fake.named("chorus-sync/v1/devices/") == []  # nothing goes up before the password is chosen
    s = key_set(api)
    assert s["key_step"] is None and s["state"] == "never"
    api.runner.tick()
    s = api.get("/api/sync/status").json()
    assert s["state"] == "synced" and s["last_sync_at"] and s["last_backup_at"]
    assert len(api.fake.named("chorus-sync/v1/devices/")) == 1


def test_connect_denied_expired_and_cancel(drive_api):
    api = drive_api
    connect(api)
    api.fake.deny = True
    from app.api.routes import sync

    for f in sync._flows.values():
        f["next_poll"] = 0
    assert api.get("/api/sync/connect/poll").json()["status"] == "denied"
    assert api.get("/api/sync/connect/poll").json()["status"] == "none"
    api.fake.deny = False
    connect(api)
    assert api.post("/api/sync/connect/cancel").status_code == 200
    assert api.get("/api/sync/status").json()["flow"] is None
    connect(api)
    for f in sync._flows.values():
        f["expires"] = 0
    assert api.get("/api/sync/connect/poll").json()["status"] == "expired"


def test_slow_down_makes_the_wait_longer(drive_api):
    api = drive_api
    api.fake.slow_down_first = True
    connect(api)
    from app.api.routes import sync

    for f in sync._flows.values():
        f["next_poll"] = 0
    assert api.get("/api/sync/connect/poll").json()["status"] == "pending"
    assert [f["interval"] for f in sync._flows.values()] == [6]


def test_settings_sync_now_devices_and_disconnect(drive_api):
    api = drive_api
    assert api.put("/api/sync/settings", json={"enabled": True}).status_code == 409  # not connected
    connected_and_keyed(api)
    api.runner.tick()
    s = api.put("/api/sync/settings", json={"audio_enabled": True, "backups_keep": 3, "device_name": "Kitchen server"}).json()
    assert (s["audio_enabled"], s["backups_keep"], s["device_name"]) == (True, 3, "Kitchen server")
    assert api.put("/api/sync/settings", json={"backups_keep": 0}).status_code == 422
    assert api.post("/api/sync/sync-now").status_code == 202
    assert api.get("/api/sync/status").json()["state"] in ("synced", "syncing")
    api.runner.tick()
    devs = api.get("/api/sync/devices").json()
    assert [(d["name"], d["this_device"]) for d in devs] == [("Kitchen server", True)]  # the new name travels with the next push
    api.fake._store(None, {"name": "chorus-sync/v1/devices/o.json.gz", "parents": ["appDataFolder"], "appProperties": {"kind": "device", "deviceId": "o", "deviceName": "Phone"}}, gzip_state())
    devs = api.get("/api/sync/devices").json()
    assert [d["name"] for d in devs] == ["Kitchen server", "Phone"]
    assert api.delete(f"/api/sync/devices/{devs[0]['device_id']}").status_code == 409
    assert [d["name"] for d in api.delete("/api/sync/devices/o").json()] == ["Kitchen server"]

    r = api.post("/api/sync/disconnect")
    assert r.status_code == 200 and r.json()["connected"] is False and r.json()["state"] == "disconnected"
    assert api.fake.revoked and api.get("/api/sync/devices").status_code == 409
    assert api.post("/api/sync/sync-now").status_code == 409


def gzip_state():
    import gzip

    return gzip.compress(json.dumps({"format": "chorus-sync", "schema": 1, "deviceId": "o", "records": {}, "tombstones": {}}).encode())


def test_status_reports_errors(drive_api):
    api = drive_api
    connected_and_keyed(api)
    api.fake.offline = True
    api.runner.tick()
    s = api.get("/api/sync/status").json()
    assert s["state"] == "offline" and s["error_message"]
    api.fake.offline = False
    api.fake.revoke_refresh_tokens()
    api.runner.clock = lambda: 10**10
    api.runner.tick()
    s = api.get("/api/sync/status").json()
    assert s["state"] == "auth" and s["error_message"]


def test_backups_list_create_restore(drive_api, tmp_path):
    api = drive_api
    connected_and_keyed(api)
    upload(api, make_wav(tmp_path / "Band - Lied.wav"))
    api.post("/api/playlists", json={"name": "Mix"})
    made = api.post("/api/sync/backups")
    assert made.status_code == 201 and made.json()["auto"] is False
    rows = api.get("/api/sync/backups").json()
    assert [r["id"] for r in rows] == [made.json()["id"]] and rows[0]["size"] > 0
    pid = api.get("/api/playlists").json()[0]["id"]
    api.delete(f"/api/playlists/{pid}")
    r = api.post(f"/api/sync/backups/{made.json()['id']}/restore")
    assert r.status_code == 200 and r.json()["playlists"] == 1 and "lyrics_to_fetch" not in r.json()
    assert [p["name"] for p in api.get("/api/playlists").json()] == ["Mix"]
    assert api.post("/api/sync/backups/nope/restore").status_code == 502


def test_google_errors_become_api_errors(drive_api):
    api = drive_api
    connected_and_keyed(api)
    api.fake.quota_full = True
    r = api.post("/api/sync/backups")
    assert r.status_code == 502 and r.json()["error"]["code"] == "sync_quota"
    api.fake.quota_full, api.fake.offline = False, True
    assert api.get("/api/sync/backups").json()["error"]["code"] == "sync_offline"


def test_config_google_file_and_toml_feed_the_settings(tmp_path, monkeypatch):
    from app.core import config
    from app.desktop import userconfig

    f = tmp_path / "g.toml"
    f.write_text('client_id = "from-file"\nclient_secret = "s"\n')
    monkeypatch.setenv("CHORUS_GOOGLE_FILE", str(f))
    s = config._google_file_fallback(config.Settings(google_client_id="", google_client_secret=""))
    assert (s.google_client_id, s.google_client_secret) == ("from-file", "s")
    assert config._google_file_fallback(config.Settings(google_client_id="env", google_client_secret="e")).google_client_id == "env"  # the environment wins
    cfg = tmp_path / "config.toml"
    cfg.write_text('google_client_id = "from-config"\ngoogle_drive_base = "http://x"\n')
    env_ = {"GOOGLE_CLIENT_ID": "env-wins"}
    userconfig.apply_google(cfg, env_)
    assert env_ == {"GOOGLE_CLIENT_ID": "env-wins", "GOOGLE_DRIVE_BASE": "http://x"}


def test_storage_and_audio_endpoints(drive_api):
    api = drive_api
    connected_and_keyed(api)
    folder = api.fake._store(None, {"name": "Chorus", "parents": [], "appProperties": {"chorusFolder": "1"}}, b"")
    api.fake.files[folder["id"]]["mimeType"] = "application/vnd.google-apps.folder"
    api.fake._store(None, {"name": "Band - a.mp3", "parents": [folder["id"]], "appProperties": {"sha256": "aa", "size": "2000"}}, b"x" * 2000)
    s = api.get("/api/sync/storage").json()
    assert s["audio_files"] == 1 and s["audio_bytes"] == 2000 and s["limit"] and s["usage"]
    api.put("/api/sync/settings", json={"audio_enabled": True})
    s = api.delete("/api/sync/audio").json()
    assert s["audio_files"] == 0 and api.get("/api/sync/status").json()["audio_enabled"] is False


HOST = {"host": "localhost:8000"}


def test_connect_mode_follows_the_address_and_the_clients(drive_api, monkeypatch):
    api = drive_api
    assert api.get("/api/sync/status", headers=HOST).json()["connect_mode"] == "code"  # only the device client is configured
    monkeypatch.setattr(env, "google_web_client_id", "web-id")
    monkeypatch.setattr(env, "google_web_client_secret", "web-secret")
    mode = lambda host, **h: api.get("/api/sync/status", headers={"host": host, **h}).json()["connect_mode"]
    assert mode("localhost:8000") == "popup" and mode("127.0.0.1:8765") == "popup"
    assert mode("192.168.1.20:8000") == "code"  # Google refuses a bare IP
    assert mode("chorus.example.org") == "code"  # ... and plain http
    assert mode("chorus.example.org", **{"x-forwarded-proto": "https"}) == "popup"
    assert mode("192.168.1.20:8000", **{"x-forwarded-proto": "https"}) == "code"
    monkeypatch.setattr(env, "google_client_id", "")
    assert mode("192.168.1.20:8000") is None and api.get("/api/sync/status", headers=HOST).json()["available"] is True


def popup(api, deny=False):
    """What the browser does: open the address /oauth/start returns, follow Google's redirect back to the callback."""
    start = api.post("/api/sync/oauth/start", headers=HOST)
    assert start.status_code == 200, start.text
    api.fake.deny = deny
    status, headers, _ = api.fake.handle("GET", start.json()["url"], {}, b"")
    assert status == 302
    from urllib.parse import urlparse

    back = urlparse(headers["Location"])
    return api.get(f"{back.path}?{back.query}", headers=HOST)


def test_popup_sign_in_with_pkce_and_state(drive_api, monkeypatch):
    api = drive_api
    monkeypatch.setattr(env, "google_web_client_id", "web-id")
    monkeypatch.setattr(env, "google_web_client_secret", "web-secret")
    start = api.post("/api/sync/oauth/start", headers=HOST).json()["url"]
    assert start.startswith("https://accounts.google.com/o/oauth2/v2/auth?")
    from urllib.parse import parse_qs, urlparse

    q = {k: v[0] for k, v in parse_qs(urlparse(start).query).items()}
    assert q["client_id"] == "web-id" and q["code_challenge_method"] == "S256" and q["redirect_uri"] == "http://localhost:8000/api/sync/oauth/callback"
    assert q["response_type"] == "code" and q["access_type"] == "offline" and q["state"]
    assert set(q["scope"].split()) == {"https://www.googleapis.com/auth/drive.appdata", "https://www.googleapis.com/auth/drive.file", "openid", "email"}
    assert api.get("/api/sync/status", headers=HOST).json()["oauth_pending"] is True
    r = popup(api)
    assert r.status_code == 200 and "chorusSync" in r.text and '"connected"' in r.text
    s = api.get("/api/sync/status", headers=HOST).json()
    assert s["connected"] and s["google_email"] == "ye@example.test" and s["oauth_pending"] is False and s["key_step"] == "set"
    assert api.fake.last_auth["code_challenge"]  # Google was given the PKCE challenge


def test_popup_refused_expired_state_and_wrong_address(drive_api, monkeypatch):
    api = drive_api
    assert api.post("/api/sync/oauth/start", headers=HOST).status_code == 409  # no Web client configured
    monkeypatch.setattr(env, "google_web_client_id", "web-id")
    assert api.post("/api/sync/oauth/start", headers={"host": "192.168.1.5:8000"}).json()["error"]["code"] == "popup_unavailable"
    r = popup(api, deny=True)
    assert '"denied"' in r.text and not api.get("/api/sync/status", headers=HOST).json()["connected"]
    assert '"expired"' in api.get("/api/sync/oauth/callback?state=forged&code=x", headers=HOST).text  # an unknown state is refused
    assert api.get("/api/sync/oauth/callback?state=forged&code=x", headers=HOST).status_code == 200
    api.post("/api/sync/oauth/start", headers=HOST)
    api.post("/api/sync/connect/cancel")
    assert api.get("/api/sync/status", headers=HOST).json()["oauth_pending"] is False


def test_password_steps_over_the_api(drive_api):
    api = drive_api
    connect(api)
    poll_until_connected(api)
    assert api.post("/api/sync/key/set", json={"password": "short"}).json()["error"]["code"] == "weak_sync_password"
    assert api.post("/api/sync/key/enter", json={"password": "whatever"}).json()["error"]["code"] == "sync_key_missing"
    s = key_set(api, "my sync password")
    assert s["state"] == "never" and api.post("/api/sync/key/set", json={"password": "another password"}).json()["error"]["code"] == "sync_key_exists"
    api.runner.tick()
    # disconnecting forgets the key; connecting again asks for the password (this Drive has one now)
    assert api.post("/api/sync/disconnect").json()["state"] == "disconnected"
    connect(api)
    poll_until_connected(api)
    s = api.get("/api/sync/status").json()
    assert s["state"] == "password" and s["key_step"] == "enter"
    r = api.post("/api/sync/key/enter", json={"password": "wrong password"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "wrong_sync_password"
    s = api.post("/api/sync/key/enter", json={"password": "my sync password"}).json()
    assert s["key_step"] is None and s["state"] in ("never", "synced", "syncing")
    # forgotten: start over deletes the cloud copy and asks for a new password
    s = api.post("/api/sync/key/reset").json()
    assert s["key_step"] == "set" and api.fake.named("chorus-sync/v1/") == []
    assert key_set(api, "the new password")["key_step"] is None


def test_backups_download_delete_and_audio_cellular(drive_api, tmp_path):
    api = drive_api
    connected_and_keyed(api)
    made = api.post("/api/sync/backups").json()
    assert made["name"].endswith(".enc") and made["kind"] == "manual"
    dl = api.get(f"/api/sync/backups/{made['id']}/download")
    assert dl.status_code == 200 and "attachment" in dl.headers["content-disposition"] and dl.json()["format"] == "chorus-backup"
    assert api.fake.files[made["id"]]["content"][:4] == b"CHSY"  # what is in Drive is encrypted; the download is not
    assert api.put("/api/sync/settings", json={"audio_cellular": True}).json()["audio_cellular"] is True
    assert api.delete(f"/api/sync/backups/{made['id']}").json() == []
    assert api.delete("/api/sync/backups/nope").status_code == 404
    assert api.get(f"/api/sync/backups/{made['id']}/download").status_code in (404, 502)


def test_change_the_sync_password(drive_api):
    api = drive_api
    connect(api)
    poll_until_connected(api)
    s = key_set(api, "the first password")
    assert s["key_created_by"]["device"] and s["key_created_by"]["at"]
    assert api.post("/api/sync/key/change", json={"current": "nope nope nope", "new": "a second password"}).json()["error"]["code"] == "wrong_sync_password"
    assert api.post("/api/sync/key/change", json={"current": "the first password", "new": "short"}).json()["error"]["code"] == "weak_sync_password"
    key_file = api.fake.named("chorus-sync/v1/key.json")[0]
    before = key_file["content"]
    assert api.post("/api/sync/key/change", json={"current": "the first password", "new": "a second password"}).status_code == 200
    assert api.fake.named("chorus-sync/v1/key.json")[0]["content"] != before
    from app.services.sync import crypto

    doc = json.loads(api.fake.named("chorus-sync/v1/key.json")[0]["content"])
    assert crypto.unwrap(doc, "a second password") == crypto.unwrap(json.loads(before), "the first password")  # the same data key
    api.runner.tick()
    assert api.post("/api/sync/disconnect").status_code == 200
    connect(api)
    poll_until_connected(api)
    assert api.get("/api/sync/status").json()["key_step"] == "enter"
    assert api.post("/api/sync/key/enter", json={"password": "the first password"}).status_code == 422
    assert api.post("/api/sync/key/enter", json={"password": "a second password"}).status_code == 200


def test_switching_audio_on_starts_a_round_at_once_and_off_stops(drive_api):
    api = drive_api
    connected_and_keyed(api)
    api.runner.tick()
    api.runner.due.clear()
    api.put("/api/sync/settings", json={"audio_enabled": True})
    uid = api.get("/api/auth/me").json()["user"]["id"]
    assert uid in api.runner.due  # a round (and the audio pass after it) is asked for
    assert api.put("/api/sync/settings", json={"audio_enabled": False}).json()["audio_enabled"] is False


def test_a_popup_token_refreshes_with_the_web_client_and_a_device_token_with_the_other(drive_api, monkeypatch):
    api = drive_api
    monkeypatch.setattr(env, "google_web_client_id", "web-id")
    monkeypatch.setattr(env, "google_web_client_secret", "web-secret")
    assert '"connected"' in popup(api).text
    assert set(api.fake.refresh_tokens.values()) == {"web-id"}  # the pop-up's token belongs to the Web client
    key_set(api)
    api.runner.tick()
    s = api.get("/api/sync/status", headers=HOST).json()
    assert s["state"] == "synced" and s["error_message"] is None  # the round refreshed it with the Web client, not the device client
    assert api.fake.named("chorus-sync/v1/devices/")
    # a device-code sign-in (the other client) on the same account afterwards works as well
    api.post("/api/sync/disconnect")
    connect(api)
    poll_until_connected(api)
    assert "cid" in set(api.fake.refresh_tokens.values())
    api.post("/api/sync/key/enter", json={"password": "a long enough password"})
    api.runner.tick()
    assert api.get("/api/sync/status").json()["state"] == "synced"
    # and disconnecting revokes with the client that issued the token
    api.post("/api/sync/disconnect")
    assert api.fake.revoked and "cid" not in set(api.fake.refresh_tokens.values())


def test_the_fake_refuses_a_refresh_with_another_clients_id(drive_api):
    from app.services.sync import google
    from tests.fake_drive import FakeGoogle

    fake = FakeGoogle()
    code = google.OAuth("https://o.test", "device-client", "s", fake.client()).start()
    fake.approve_after = 0
    tok = google.OAuth("https://o.test", "device-client", "s", fake.client()).poll(code.device_code)
    google.OAuth("https://o.test", "device-client", "s", fake.client()).refresh(tok.refresh_token)
    import pytest as _pytest

    with _pytest.raises(google.AuthError):
        google.OAuth("https://o.test", "web-client", "s", fake.client()).refresh(tok.refresh_token)


def test_the_popup_callback_only_works_for_the_account_that_started_it(drive_api, monkeypatch):
    from urllib.parse import urlparse

    from fastapi.testclient import TestClient

    from app.main import app

    api = drive_api
    monkeypatch.setattr(env, "google_web_client_id", "web-id")
    start = api.post("/api/sync/oauth/start", headers=HOST).json()["url"]
    status, headers, _ = api.fake.handle("GET", start, {}, b"")
    back = urlparse(headers["Location"])
    stranger = TestClient(app)  # another browser: it has no session (the guest), or another account's
    r = stranger.get(f"{back.path}?{back.query}", headers=HOST)
    assert "somebody else" in r.text and '"connected"' not in r.text
    assert not api.get("/api/sync/status", headers=HOST).json()["connected"]
    assert api.get("/api/sync/status", headers=HOST).json()["oauth_pending"] is True  # the person who started it can still finish it
    r = api.get(f"{back.path}?{back.query}", headers=HOST)
    assert '"connected"' in r.text and api.get("/api/sync/status", headers=HOST).json()["connected"]
