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
    assert s["connected"] and s["google_email"] == "ye@example.test" and s["enabled"] and s["backups_enabled"] and s["state"] == "never" and s["flow"] is None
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
    connect(api)
    poll_until_connected(api)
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
    connect(api)
    poll_until_connected(api)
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
    connect(api)
    poll_until_connected(api)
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
    connect(api)
    poll_until_connected(api)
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
    connect(api)
    poll_until_connected(api)
    api.fake._store(None, {"name": "chorus-sync/v1/audio/a.mp3", "parents": ["appDataFolder"], "appProperties": {"kind": "audio"}}, b"x" * 2000)
    s = api.get("/api/sync/storage").json()
    assert s["audio_files"] == 1 and s["audio_bytes"] == 2000 and s["limit"] and s["usage"]
    api.put("/api/sync/settings", json={"audio_enabled": True})
    s = api.delete("/api/sync/audio").json()
    assert s["audio_files"] == 0 and api.get("/api/sync/status").json()["audio_enabled"] is False
