import gzip
import json
import time
from datetime import timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

from app.core.config import settings as env
from app.db.models import DictionaryEntry, Game, Lyrics, Playlist, PlaylistSong, Song, SongSource, SyncState
from app.db.models.types import utcnow
from app.services.sync import audio, cloud, crypto, google, secrets
from app.services.sync import backup as backup_service
from app.services.sync.lyrics_fetch import awaiting_sync
from app.services.sync.runner import SyncRunner
from app.services.sync.track import change_listeners
from tests.fake_drive import FakeGoogle
from tests.test_sync_roundtrip import HASH_A, HASH_B, NOW, Device, by_hash, make_word


@pytest.fixture
def world(tmp_path, monkeypatch):
    monkeypatch.setattr(env, "media_dir", str(tmp_path / "data" / "media"))
    monkeypatch.setattr(env, "google_client_id", "cid")
    fake = FakeGoogle()
    a, b = Device(), Device()
    yield fake, a, b
    for d in (a, b):
        d.session.close()
        d.engine.dispose()


def link(fake: FakeGoogle, d: Device, name: str) -> SyncState:
    """Connect a device to the fake Drive as the sign-in would leave it."""
    refresh = f"refresh-{name}"
    fake.refresh_tokens.add(refresh)
    st = cloud.ensure_state(d.session, d.user)
    st.refresh_token_enc, st.google_email, st.enabled, st.device_name, st.backups_enabled = secrets.encrypt(refresh), fake.email, True, name, True
    if not getattr(fake, "keyset", None):  # the first device made the sync password; the others were given the same key (as if they had typed it)
        doc, key = crypto.new_key("a sync password", n=1024)
        fake._store(None, {"name": crypto.KEY_FILE, "parents": ["appDataFolder"], "appProperties": {"kind": "key", "keyId": doc["keyId"]}}, json.dumps(doc).encode())
        fake.keyset = (key, doc["keyId"])
    cloud._store_key(st, *fake.keyset)
    d.session.commit()
    return st


def drive_of(fake: FakeGoogle, d: Device) -> google.Drive:
    return cloud.make_drive(cloud.get_state(d.session, d.user), fake.client(), sleep=lambda s: None)


def rnd(fake, d, **kw):
    return cloud.run_round(d.session, d.user, drive_of(fake, d), **kw)


def test_two_servers_sync_through_one_drive(world):
    fake, a, b = world
    link(fake, a, "Server A"), link(fake, b, "Server B")
    s = a.song()
    s.title = "Du Hast"
    a.session.commit()
    a.lyrics(s)
    make_word(a, reviewed=NOW)
    r = rnd(fake, a)
    assert r.pushed and r.pulled == 0
    assert len(fake.named("chorus-sync/v1/devices/")) == 1

    r = rnd(fake, b)  # b pulls a's file, merges, and pushes its own
    assert r.pulled == 1 and r.pushed
    assert by_hash(b, HASH_A).title == "Du Hast" and by_hash(b, HASH_A).source == SongSource.cloud
    assert b.session.scalar(select(DictionaryEntry)).reps == 1
    assert len(fake.named("chorus-sync/v1/devices/")) == 2

    # nothing changed: nothing downloaded, nothing uploaded
    uploads = [r for r in fake.requests if r.startswith(("POST /upload", "PATCH /upload"))]
    r = rnd(fake, b)
    assert (r.pulled, r.pushed) == (0, False)
    assert [r for r in fake.requests if r.startswith(("POST /upload", "PATCH /upload"))] == uploads

    # b edits, a follows
    by_hash(b, HASH_A).title = "Du Hast (b)"
    b.session.commit()
    assert rnd(fake, b).pushed
    r = rnd(fake, a)
    assert r.pulled == 1 and by_hash(a, HASH_A).title == "Du Hast (b)"


def test_both_edit_while_apart_and_converge(world):
    fake, a, b = world
    link(fake, a, "A"), link(fake, b, "B")
    a.song(), b.song()
    by_hash(a, HASH_A).title = "from a"
    a.session.commit()
    time.sleep(0.01)  # a real later edit (equal milliseconds tie, and the device id would decide)
    by_hash(b, HASH_A).title = "from b"
    b.session.commit()
    for d in (a, b, a, b):
        rnd(fake, d)
    assert by_hash(a, HASH_A).title == by_hash(b, HASH_A).title == "from b"


def test_lyrics_lines_are_fetched_for_the_chosen_lrclib_entry(world):
    fake, a, b = world
    link(fake, a, "A"), link(fake, b, "B")
    a.lyrics(a.song())
    rnd(fake, a)
    seen = []

    def fetch(session, ids):
        seen.append(ids)
        row = session.get(Lyrics, ids[0])
        from app.db.models import LyricLine

        row.lines = [LyricLine(sequence=0, start_time=0.0, end_time=1.0, text="from LRCLIB")]
        for o in row.song.lyrics:
            o.is_active = o is row
        session.commit()
        return 1

    r = rnd(fake, b, fetch_lyrics=fetch)
    assert r.lyrics_filled == 1 and len(seen) == 1
    assert rnd(fake, b, fetch_lyrics=fetch).lyrics_filled == 0 and len(seen) == 1  # nothing is pending any more


def test_games_that_wait_for_lyrics_are_retried(world):
    fake, a, b = world
    link(fake, a, "A"), link(fake, b, "B")
    s = a.song()
    lyr = a.lyrics(s)
    a.session.add(Game(user_id=a.user.id, song_id=s.id, lyrics_id=lyr.id, language="de", difficulty="easy", started_at=NOW, finished_at=NOW, score=9))
    a.session.commit()
    rnd(fake, a)
    # b's first round has no way to fetch lyrics for the song; the placeholder row exists, so the game comes in right away
    r = rnd(fake, b)
    assert b.session.scalars(select(Game)).all().__len__() == 1


def test_forget_device_and_own_device_is_refused(world):
    fake, a, b = world
    sa, sb = link(fake, a, "A"), link(fake, b, "B")
    rnd(fake, a), rnd(fake, b)
    devices = cloud.list_devices(drive_of(fake, a), sa)
    assert [(d["name"], d["this_device"]) for d in devices] == [("A", True), ("B", False)]
    from app.core.errors import AppError

    with pytest.raises(AppError):
        cloud.forget_device(drive_of(fake, a), sa, sa.device_id)
    cloud.forget_device(drive_of(fake, a), sa, sb.device_id)
    assert [d["name"] for d in cloud.list_devices(drive_of(fake, a), sa)] == ["A"]


def test_newer_schema_file_is_skipped_and_reported(world):
    fake, a, b = world
    sa = link(fake, a, "A")
    fake._store(None, {"name": "chorus-sync/v1/devices/future.json.gz", "parents": ["appDataFolder"], "appProperties": {"kind": "device", "deviceId": "future", "deviceName": "Tablet", "schema": "2"}}, b"{}")
    r = rnd(fake, a)
    assert r.newer_schema == ["Tablet"] and r.pushed
    err = cloud.error_of(cloud.get_state(a.session, a.user))
    assert err["kind"] == "newer_schema" and err["message"].startswith("Tablet uses a newer version")
    assert a.session.scalars(select(Song)).all() == []


def test_a_damaged_device_file_is_ignored(world):
    fake, a, _ = world
    link(fake, a, "A")
    fake._store(None, {"name": "chorus-sync/v1/devices/x.json.gz", "parents": ["appDataFolder"], "appProperties": {"kind": "device", "deviceId": "x", "schema": "1"}}, b"not gzip")
    assert rnd(fake, a).pulled == 0


def test_tombstones_travel_through_drive(world):
    fake, a, b = world
    link(fake, a, "A"), link(fake, b, "B")
    a.song(), b.song()
    rnd(fake, a), rnd(fake, b)
    by_hash(a, HASH_A).removed = True
    a.session.commit()
    rnd(fake, a), rnd(fake, b)
    assert by_hash(b, HASH_A).removed


def test_first_connect_with_data_on_both_sides_merges_everything(world):
    fake, a, b = world
    link(fake, a, "A"), link(fake, b, "B")
    a.song(HASH_A, "Only on a")
    b.song(HASH_B, "Only on b")
    make_word(a, "haus"), make_word(b, "baum", translation="tree")
    for d in (a, b, a):
        rnd(fake, d)
    for d in (a, b):
        assert {s.content_hash for s in d.session.scalars(select(Song))} == {HASH_A, HASH_B}
        assert {e.word for e in d.session.scalars(select(DictionaryEntry))} == {"haus", "baum"}


# ---------- backups ----------
def test_backup_create_list_prune_and_restore(world):
    fake, a, b = world
    st = link(fake, a, "A")
    link(fake, b, "B")
    st.backups_keep = 2
    a.song()
    make_word(a)
    d = drive_of(fake, a)
    t = utcnow()
    manual = cloud.create_backup(a.session, a.user, d, auto=False, now=t)
    for i in range(1, 4):
        cloud.create_backup(a.session, a.user, d, auto=True, now=t + timedelta(minutes=i))
    rows = cloud.list_backups(d)
    assert len(rows) == 3 and [r["auto"] for r in rows] == [True, True, False]  # 2 automatic kept, the manual one stays
    assert manual["id"] in {r["id"] for r in rows} and rows[0]["device"] == "A" and rows[0]["size"] > 0
    assert fake.named("chorus-sync/v1/backups/chorus-backup-")[0]["name"].endswith("-A.enc")

    out = cloud.restore_from_drive(b.session, b.user, drive_of(fake, b), manual["id"])
    assert out["songs"] == 1 and out["words"] == 1 and out["saved_as"]
    assert by_hash(b, HASH_A) is not None and b.session.scalar(select(DictionaryEntry)).word == "haus"
    assert cloud.get_state(b.session, b.user).last_push_hash is None  # a full push follows
    kinds = sorted(r["kind"] for r in cloud.list_backups(drive_of(fake, b)))
    assert kinds == ["auto", "auto", "manual", "restore"]  # b's own drive is the same Drive: the one taken just before the restore is there
    assert [r["kind"] for r in rows] == ["auto", "auto", "manual"]


def test_storage_and_remove_audio(world):
    fake, a, _ = world
    st = link(fake, a, "A")
    st.audio_enabled = True
    a.session.commit()
    d = drive_of(fake, a)
    folder = audio.ensure_folder(d)
    for sha, data in (("abc", b"x" * 100), ("def", b"y" * 50)):  # song files in the visible Chorus folder
        fake._store(None, {"name": f"Band - {sha}.mp3", "parents": [folder], "appProperties": {"sha256": sha, "size": str(len(data))}}, data)
    d.create("chorus-sync/v1/devices/z.json.gz", b"z" * 10, {"kind": "device", "deviceId": "z"})
    key_size = len(fake.named("chorus-sync/v1/key.json")[0]["content"])
    s = cloud.storage(d)
    assert (s["audio_files"], s["audio_bytes"], s["chorus"], s["usage"]) == (2, 150, 160 + key_size, 1048576)
    s = cloud.remove_audio(a.session, a.user, d)
    assert (s["audio_files"], s["chorus"]) == (0, 10 + key_size) and not cloud.get_state(a.session, a.user).audio_enabled


def test_auto_backup_is_daily_and_only_when_something_changed(world):
    fake, a, _ = world
    st = link(fake, a, "A")
    a.song()
    now = utcnow()
    assert cloud.auto_backup_due(a.session, a.user, now)
    cloud.create_backup(a.session, a.user, drive_of(fake, a), auto=True, now=now)
    assert not cloud.auto_backup_due(a.session, a.user, now + timedelta(hours=2))
    assert not cloud.auto_backup_due(a.session, a.user, now + timedelta(days=2))  # a day has passed, but nothing changed
    by_hash(a, HASH_A).title = "changed"
    a.session.commit()
    assert not cloud.auto_backup_due(a.session, a.user, now + timedelta(hours=2))
    assert cloud.auto_backup_due(a.session, a.user, now + timedelta(days=2))
    st.backups_enabled = False
    a.session.commit()
    assert not cloud.auto_backup_due(a.session, a.user, now + timedelta(days=9))


# ---------- the runner ----------
class Clock:
    t = 1000.0

    def __call__(self):
        return self.t


def make_runner(fake, d, clock=None, **kw):
    return SyncRunner(sessionmaker(bind=d.engine, expire_on_commit=False), http=fake.client(), clock=clock or Clock(), drive_options={"sleep": lambda s: None}, lrclib=lambda s: None, **kw)


def test_runner_runs_a_round_when_triggered_and_every_fifteen_minutes(world):
    fake, a, _ = world
    link(fake, a, "A")
    a.song()
    clock = Clock()
    runner = make_runner(fake, a, clock)
    assert runner.tick() == []
    runner.trigger(a.user.id)
    assert runner.tick() == [a.user.id]
    st = cloud.get_state(a.session, a.user)
    a.session.refresh(st)
    assert st.last_sync_at is not None and st.last_error is None and len(fake.named("chorus-sync/v1/devices/")) == 1
    assert runner.tick() == []
    clock.t += 899
    assert runner.tick() == []
    clock.t += 2
    assert runner.tick() == [a.user.id]


def test_runner_debounces_local_changes_by_thirty_seconds(world):
    fake, a, _ = world
    link(fake, a, "A")
    clock = Clock()
    runner = make_runner(fake, a, clock)
    runner.refresh_enabled()
    runner.notify_change()
    clock.t += 20
    runner.notify_change()  # another change: the wait starts again
    clock.t += 20
    assert runner.tick() == []
    clock.t += 11
    assert runner.tick() == [a.user.id]


def test_a_change_commit_notifies_the_runner(world):
    fake, a, _ = world
    link(fake, a, "A")
    runner = make_runner(fake, a)
    runner.refresh_enabled()
    change_listeners.append(runner.notify_change)
    try:
        s = a.song()
        assert a.user.id in runner.due  # a new song is something to push (it carries no stamp, but it is in the library now)
        runner.due.clear()
        s.title = "edited"
        a.session.commit()
        assert a.user.id in runner.due
    finally:
        change_listeners.remove(runner.notify_change)


def test_runner_offline_backs_off_and_recovers(world):
    fake, a, _ = world
    link(fake, a, "A")
    clock = Clock()
    runner = make_runner(fake, a, clock)
    fake.offline = True
    runner.trigger(a.user.id)
    runner.tick()
    st = cloud.get_state(a.session, a.user)
    a.session.refresh(st)
    assert cloud.error_of(st)["kind"] == "offline" and st.last_sync_at is None
    assert runner.due[a.user.id] == clock.t + 30
    clock.t += 31
    runner.tick()
    assert runner.due[a.user.id] == clock.t + 60  # doubling
    fake.offline = False
    clock.t += 61
    runner.tick()
    a.session.refresh(st)
    assert st.last_error is None and st.last_sync_at is not None and runner.due[a.user.id] == clock.t + 900


def test_runner_auth_error_stops_until_the_person_signs_in_again(world):
    fake, a, _ = world
    link(fake, a, "A")
    fake.revoke_refresh_tokens()
    runner = make_runner(fake, a)
    runner.trigger(a.user.id)
    runner.tick()
    st = cloud.get_state(a.session, a.user)
    a.session.refresh(st)
    assert cloud.error_of(st)["kind"] == "auth" and a.user.id not in runner.due


def test_quota_error_is_reported_and_retried(world):
    fake, a, _ = world
    link(fake, a, "A")
    a.song()
    fake.quota_full = True
    runner = make_runner(fake, a)
    runner.trigger(a.user.id)
    runner.tick()
    st = cloud.get_state(a.session, a.user)
    a.session.refresh(st)
    assert cloud.error_of(st)["kind"] == "quota" and a.user.id in runner.due


def test_unreachable_is_only_reported_after_a_minute(world):
    fake, a, _ = world
    st = link(fake, a, "A")
    now = utcnow()
    cloud.set_error(st, google.Unreachable("HTTP 503"), now)
    assert cloud.error_of(st, now + timedelta(seconds=30)) is None
    cloud.set_error(st, google.Unreachable("HTTP 503"), now + timedelta(seconds=30))  # the same kind keeps its first time
    assert cloud.error_of(st, now + timedelta(seconds=61))["kind"] == "unreachable"


def test_runner_skips_accounts_that_are_off_or_disconnected(world):
    fake, a, _ = world
    st = link(fake, a, "A")
    st.enabled = False
    a.session.commit()
    runner = make_runner(fake, a)
    runner.trigger(a.user.id)
    runner.tick()
    assert fake.requests == [] and a.user.id not in runner.due


def test_runner_makes_an_automatic_backup_after_the_round(world):
    fake, a, _ = world
    link(fake, a, "A")
    a.song()
    runner = make_runner(fake, a)
    runner.trigger(a.user.id)
    runner.tick()
    assert len(fake.named("chorus-sync/v1/backups/")) == 1
    runner.trigger(a.user.id)
    runner.tick()
    assert len(fake.named("chorus-sync/v1/backups/")) == 1  # once a day


def test_the_refresh_token_is_encrypted_in_the_database(world, tmp_path):
    fake, a, _ = world
    st = link(fake, a, "A")
    assert "refresh-A" not in st.refresh_token_enc and secrets.decrypt(st.refresh_token_enc) == "refresh-A"
    assert (tmp_path / "data" / "sync.key").is_file() and oct((tmp_path / "data" / "sync.key").stat().st_mode)[-3:] == "600"


# ---------- the data key and the encrypted files ----------
def test_cloud_files_are_encrypted_and_only_the_key_opens_them(world):
    fake, a, _ = world
    link(fake, a, "A")
    s = a.song()
    s.title = "Secret title"
    a.session.commit()
    rnd(fake, a)
    cloud.create_backup(a.session, a.user, drive_of(fake, a), auto=False)
    for f in fake.named("chorus-sync/v1/devices/") + fake.named("chorus-sync/v1/backups/"):
        blob = f["content"]
        assert blob[:4] == b"CHSY" and b"Secret title" not in blob and b"records" not in blob and f["name"].endswith(".enc")
        assert crypto.key_id_of(blob) == fake.keyset[1]
    plain = gzip.decompress(crypto.decrypt(*fake.keyset, fake.named("chorus-sync/v1/devices/")[0]["content"]))
    assert b"Secret title" in plain
    key_file = fake.named("chorus-sync/v1/key.json")[0]
    assert b"Secret title" not in key_file["content"] and json.loads(key_file["content"])["format"] == "chorus-key"


def test_a_second_device_types_the_password_and_wrong_ones_are_refused(world):
    fake, a, b = world
    sa = link(fake, a, "A")
    rnd(fake, a)
    sb = cloud.ensure_state(b.session, b.user)  # b is connected but has no key
    sb.refresh_token_enc, sb.google_email, sb.device_name = secrets.encrypt("refresh-b"), fake.email, "B"
    fake.refresh_tokens.add("refresh-b")
    b.session.commit()
    from app.core.errors import AppError

    assert cloud.check_key(b.session, b.user, drive_of(fake, b)) == "enter"
    assert rnd(fake, b).needs_password == "enter"  # nothing is done until the password is typed
    with pytest.raises(AppError) as e:
        cloud.enter_password(b.session, b.user, drive_of(fake, b), "not the password")
    assert e.value.code == "wrong_sync_password" and cloud.get_state(b.session, b.user).key_state == "enter"
    cloud.enter_password(b.session, b.user, drive_of(fake, b), "a sync password")
    assert cloud.get_state(b.session, b.user).key_state == "ready" and "a sync password" not in (cloud.get_state(b.session, b.user).data_key_enc or "")
    assert rnd(fake, b).pulled == 1


def test_the_first_device_chooses_a_password_and_it_must_be_long_enough(world):
    fake, a, _ = world
    st = cloud.ensure_state(a.session, a.user)
    st.refresh_token_enc, st.device_name = secrets.encrypt("refresh-a"), "A"
    fake.refresh_tokens.add("refresh-a")
    a.session.commit()
    from app.core.errors import AppError

    assert cloud.check_key(a.session, a.user, drive_of(fake, a)) == "set"
    assert rnd(fake, a).needs_password == "set"
    with pytest.raises(AppError) as e:
        cloud.set_password(a.session, a.user, drive_of(fake, a), "short")
    assert e.value.code == "weak_sync_password"
    cloud.set_password(a.session, a.user, drive_of(fake, a), "a long enough password")
    assert cloud.check_key(a.session, a.user, drive_of(fake, a)) == "ready" and rnd(fake, a).pushed
    with pytest.raises(AppError):  # a second "first device" is refused: the account has a password now
        cloud.set_password(a.session, a.user, drive_of(fake, a), "another long password")


def test_start_over_deletes_the_cloud_copy_and_the_other_device_is_asked_again(world):
    fake, a, b = world
    link(fake, a, "A"), link(fake, b, "B")
    a.song()
    rnd(fake, a), rnd(fake, b)
    cloud.create_backup(a.session, a.user, drive_of(fake, a), auto=False)
    assert len(fake.named("chorus-sync/v1/")) >= 4
    cloud.start_over(a.session, a.user, drive_of(fake, a))
    assert fake.named("chorus-sync/v1/") == [] and cloud.get_state(a.session, a.user).key_state == "set"
    assert cloud.get_state(a.session, a.user).last_push_hash is None and a.session.scalars(select(Song)).all()  # local data untouched
    cloud.set_password(a.session, a.user, drive_of(fake, a), "a brand new password")
    assert rnd(fake, a).pushed and len(fake.named("chorus-sync/v1/devices/")) == 1
    assert rnd(fake, b).needs_password == "enter"  # b's key does not fit the new key file
    cloud.enter_password(b.session, b.user, drive_of(fake, b), "a brand new password")
    assert rnd(fake, b).pushed and by_hash(b, HASH_A) is not None


def test_files_written_under_an_old_key_are_ignored(world):
    fake, a, b = world
    link(fake, a, "A")
    rnd(fake, a)
    # a stale file from a device that was never told about the start-over
    other = crypto.encrypt(b"k" * 32, "ffffffffffffffff", gzip.compress(b"{}"))
    fake._store(None, {"name": "chorus-sync/v1/devices/old.enc", "parents": ["appDataFolder"], "appProperties": {"kind": "device", "deviceId": "old", "schema": "1"}}, other)
    assert rnd(fake, a).pulled == 0


def test_backup_download_and_delete_use_the_key(world):
    fake, a, _ = world
    link(fake, a, "A")
    a.song()
    d = drive_of(fake, a)
    row = cloud.create_backup(a.session, a.user, d, auto=False)
    doc = json.loads(cloud.backup_bytes(a.session, a.user, d, row["id"]))
    assert doc["format"] == "chorus-backup" and len(doc["tables"]["songs"]) == 1
    from app.core.errors import AppError

    cloud.delete_backup(d, row["id"])
    assert cloud.list_backups(d) == []
    with pytest.raises(AppError) as e:
        cloud.delete_backup(d, "nope")
    assert e.value.code == "backup_not_found"


def test_a_new_device_takes_the_lines_from_a_backup_and_looks_nothing_up(world):
    fake, a, b = world
    link(fake, a, "A"), link(fake, b, "B")
    a.lyrics(a.song())
    rnd(fake, a)
    cloud.create_backup(a.session, a.user, drive_of(fake, a), auto=True)

    def fetch(session, ids):
        raise AssertionError("the lyrics service is not asked")

    r = rnd(fake, b, fetch_lyrics=fetch)
    s = by_hash(b, HASH_A)
    assert r.lyrics_filled == 1
    assert [(l.text) for o in s.lyrics if o.is_active for l in o.lines] == ["Du hast", "mich gefragt"]
    assert s.lyrics_status.value == "found"


def test_nothing_is_looked_up_for_a_song_whose_lyrics_come_from_sync(world):
    fake, a, b = world
    link(fake, a, "A"), link(fake, b, "B")
    a.lyrics(a.song())
    rnd(fake, a)
    rnd(fake, b)  # no backup and no lyrics service: the choice waits without its lines
    assert awaiting_sync(b.session, by_hash(b, HASH_A))
    assert not awaiting_sync(b.session, b.song(HASH_B, title="Ohne dich"))


def test_a_restore_fills_a_choice_that_has_no_lines_yet(world):
    fake, a, b = world
    link(fake, a, "A"), link(fake, b, "B")
    a.lyrics(a.song())
    rnd(fake, a)
    doc = json.loads(json.dumps(backup_service.export_backup(a.session, a.user)))
    rnd(fake, b)
    assert not any(o.lines for o in by_hash(b, HASH_A).lyrics)
    backup_service.restore_backup(b.session, b.user, doc)
    s = by_hash(b, HASH_A)
    assert [len(o.lines) for o in s.lyrics if o.is_active] == [2]
