import json

import httpx
import pytest

from app.services.sync import google
from tests.fake_drive import EMAIL, FakeGoogle


def oauth(fake: FakeGoogle) -> google.OAuth:
    return google.OAuth("https://oauth.test", "cid", "secret", fake.client())


def drive(fake: FakeGoogle, token: str | None = None, **kw) -> google.Drive:
    sleeps: list[float] = []
    kw.setdefault("sleep", sleeps.append)
    d = google.Drive("https://drive.test", token or (lambda: _token(fake)), fake.client(), **kw)
    d.sleeps = sleeps  # type: ignore[attr-defined]
    return d


def _token(fake: FakeGoogle) -> str:
    refresh = next(iter(fake.refresh_tokens), None)
    if refresh is None:
        fake.refresh_tokens.add("r0")
        refresh = "r0"
    return oauth(fake).refresh(refresh).access_token


# ---------- device flow ----------
def test_device_flow_pending_then_approved():
    fake = FakeGoogle()
    o = oauth(fake)
    code = o.start()
    assert code.user_code.startswith("ABCD") and code.verification_url == "https://www.google.com/device" and code.interval == 1
    with pytest.raises(google.FlowPending):
        o.poll(code.device_code)
    with pytest.raises(google.FlowPending):
        o.poll(code.device_code)
    t = o.poll(code.device_code)
    assert t.refresh_token and t.email == EMAIL and t.access_token


def test_device_flow_slow_down_denied_expired():
    fake = FakeGoogle()
    fake.slow_down_first = True
    o = oauth(fake)
    code = o.start()
    with pytest.raises(google.FlowSlowDown):
        o.poll(code.device_code)
    fake.deny = True
    with pytest.raises(google.FlowDenied):
        o.poll(code.device_code)
    fake.deny, fake.expire = False, True
    with pytest.raises(google.FlowExpired):
        o.poll(code.device_code)


def test_refresh_and_revoke():
    fake = FakeGoogle()
    o = oauth(fake)
    code = o.start()
    fake.approve_after = 0
    t = o.poll(code.device_code)
    assert o.refresh(t.refresh_token).access_token != t.access_token
    o.revoke(t.refresh_token)
    assert fake.revoked == [t.refresh_token]
    with pytest.raises(google.AuthError):
        o.refresh(t.refresh_token)


def test_oauth_offline():
    fake = FakeGoogle()
    fake.offline = True
    with pytest.raises(google.Offline):
        oauth(fake).start()


# ---------- Drive ----------
def test_create_list_get_update_delete():
    fake = FakeGoogle()
    d = drive(fake)
    a = d.create("chorus-sync/v1/devices/a.json.gz", b"one", {"kind": "device", "deviceId": "a"})
    d.create("chorus-sync/v1/backups/x.json.gz", b"bk", {"kind": "backup"})
    assert [f["name"] for f in d.list("appProperties has { key='kind' and value='device' }")] == ["chorus-sync/v1/devices/a.json.gz"]
    assert len(d.list("name contains 'chorus-sync/v1/'")) == 2
    assert d.get_media(a["id"]) == b"one"
    b = d.update(a["id"], b"two" * 1000, {"kind": "device", "deviceId": "a"})
    assert b["id"] == a["id"] and b["modifiedTime"] > a["modifiedTime"] and d.get_media(a["id"]) == b"two" * 1000
    d.delete(a["id"])
    assert len(d.list("name contains 'devices'")) == 0
    assert d.quota() == {"limit": 16106127360, "usage": 1048576}


def test_binary_content_survives_multipart():
    fake = FakeGoogle()
    data = bytes(range(256)) * 50 + b"\r\n--boundary\r\n"
    d = drive(fake)
    f = d.create("x", data, {"kind": "t"})
    assert d.get_media(f["id"]) == data


def test_resumable_upload_in_chunks():
    fake = FakeGoogle()
    d = drive(fake)
    data = b"A" * 25
    f = d.resumable_upload("chorus-sync/v1/audio/abc.mp3", [data[:10], data[10:20], data[20:]], len(data), {"kind": "audio", "sha": "abc"})
    assert d.get_media(f["id"]) == data and fake.files[f["id"]]["appProperties"]["sha"] == "abc"


def test_rate_limits_and_server_errors_are_retried_with_growing_pauses():
    fake = FakeGoogle()
    d = drive(fake)
    fake.fail_next = [(403, "rateLimitExceeded"), (503, ""), (429, "")]
    assert d.list("name contains 'x'") == []
    assert d.sleeps == [1.0, 2.0, 4.0]


def test_gives_up_after_the_attempts_and_says_unreachable():
    fake = FakeGoogle()
    d = drive(fake, attempts=3)
    fake.fail_next = [(500, "")] * 5
    with pytest.raises(google.Unreachable):
        d.list("name contains 'x'")
    assert d.sleeps == [1.0, 2.0]


def test_pause_is_capped_at_five_minutes():
    fake = FakeGoogle()
    d = drive(fake, attempts=12)
    fake.fail_next = [(503, "")] * 11
    d.list("name contains 'x'")
    assert max(d.sleeps) == 300 and d.sleeps[:3] == [1, 2, 4]


def test_storage_quota_is_surfaced_not_retried():
    fake = FakeGoogle()
    d = drive(fake)
    fake.quota_full = True
    with pytest.raises(google.QuotaExceeded):
        d.create("x", b"y", {"kind": "t"})
    assert d.sleeps == []


def test_offline_and_auth_errors():
    fake = FakeGoogle()
    d = drive(fake)
    fake.offline = True
    with pytest.raises(google.Offline):
        d.list("name contains 'x'")
    fake.offline = False
    bad = google.Drive("https://drive.test", lambda: "nope", fake.client(), sleep=lambda s: None)
    with pytest.raises(google.AuthError):
        bad.list("name contains 'x'")


def test_a_stale_access_token_is_replaced_once():
    fake = FakeGoogle()
    fake.refresh_tokens.add("r1")
    tokens = [oauth(fake).refresh("r1").access_token]
    fake.access_tokens.clear()  # the token ran out

    class Source:
        def __call__(self):
            if not tokens:
                tokens.append(oauth(fake).refresh("r1").access_token)
            return tokens[-1]

        def invalidate(self):
            tokens.clear()

    d = google.Drive("https://drive.test", Source(), fake.client(), sleep=lambda s: None)
    assert d.list("name contains 'x'") == []


def test_email_of_handles_junk():
    assert google.email_of(None) is None and google.email_of("abc") is None and google.email_of("a.%%%.c") is None
