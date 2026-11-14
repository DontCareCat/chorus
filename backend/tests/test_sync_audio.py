import hashlib
import json
from pathlib import Path

import pytest
from sqlalchemy import select

from app.core.config import settings as env
from app.db.models import Song, SongSource
from app.services.library.scanner import register_song
from app.services.sync import audio, cloud, google
from app.services.sync.runner import SyncRunner
from tests.conftest import make_wav
from tests.test_sync_cloud import Clock, drive_of, link, make_runner, rnd, world  # noqa: F401
from tests.test_sync_roundtrip import by_hash


def add_song(d, tmp_path, seed, title="Lied", artist="Band", seconds=2.0, media="data/media-a") -> Song:
    """A real file, registered the way an upload is (copied into this device's media folder)."""
    wav = make_wav(tmp_path / f"in-{seed}.wav", seconds=seconds, seed=seed)
    song, _ = register_song(d.session, wav, SongSource.upload, "de", tmp_path / media)
    song.title, song.artist = title, artist
    d.session.commit()
    return song


def enable(fake, d, name):
    st = link(fake, d, name)
    st.audio_enabled = True
    d.session.commit()
    return st


def remote(fake):
    return [f for f in fake.files.values() if "sha256" in f["appProperties"]]


def sha_of(song: Song) -> str:
    return hashlib.sha256(Path(song.file_path).read_bytes()).hexdigest()


def test_uploads_the_files_the_drive_does_not_have_into_one_visible_folder(world, tmp_path):
    fake, a, _ = world
    enable(fake, a, "A")
    s1, s2 = add_song(a, tmp_path, 1, "Du hast", "Rammstein"), add_song(a, tmp_path, 2, "Sonne/Live: 2", "Rammstein")
    res = audio.sync_audio(a.session, a.user, drive_of(fake, a))
    assert res.uploaded == 2
    folders = [f for f in fake.files.values() if f.get("mimeType") == "application/vnd.google-apps.folder"]
    assert len(folders) == 1 and folders[0]["name"] == "Chorus" and folders[0]["appProperties"] == {"chorusFolder": "1"} and folders[0]["parents"] == []
    files = {f["name"]: f for f in remote(fake)}
    assert sorted(files) == ["Rammstein - Du hast.wav", "Rammstein - Sonne Live 2.wav"]  # <artist> - <title>.<ext>, safe characters
    f = files["Rammstein - Du hast.wav"]
    assert f["parents"] == [folders[0]["id"]] and f["appProperties"] == {"sha256": s1.content_hash, "size": str(len(f["content"]))}
    assert f["content"] == Path(s1.file_path).read_bytes()
    again = audio.sync_audio(a.session, a.user, drive_of(fake, a))  # nothing new: nothing sent, the folder is found again
    assert again.uploaded == 0 and len([x for x in fake.files.values() if x.get("mimeType") == "application/vnd.google-apps.folder"]) == 1


def test_nothing_happens_while_audio_is_off(world, tmp_path):
    fake, a, _ = world
    link(fake, a, "A")
    add_song(a, tmp_path, 1)
    assert audio.sync_audio(a.session, a.user, drive_of(fake, a)).uploaded == 0 and remote(fake) == []
    assert not any(f.get("mimeType") == "application/vnd.google-apps.folder" for f in fake.files.values())  # not even the folder is made


def test_big_files_youtube_removed_and_cloud_songs_stay_home(world, tmp_path, monkeypatch):
    fake, a, _ = world
    enable(fake, a, "A")
    big = add_song(a, tmp_path, 1, "Big", seconds=3.0)
    small = add_song(a, tmp_path, 2, "Small", seconds=1.0)
    gone = add_song(a, tmp_path, 3, "Gone")
    gone.removed = True
    a.session.add(Song(title="Clip", artist="", duration=10, language="de", source=SongSource.youtube, youtube_id="abc12345678", content_hash="youtube:abc12345678", available=True))
    a.session.add(Song(title="Far", artist="", duration=10, language="de", source=SongSource.cloud, content_hash="ff" * 32, available=False))
    a.session.commit()
    monkeypatch.setattr(audio, "MAX_BYTES", Path(big.file_path).stat().st_size - 1)
    res = audio.sync_audio(a.session, a.user, drive_of(fake, a))
    assert res.uploaded == 1 and res.skipped_big == 1 and [f["appProperties"]["sha256"] for f in remote(fake)] == [small.content_hash]


def test_files_go_up_in_pieces_and_progress_counts_files_and_bytes(world, tmp_path, monkeypatch):
    fake, a, _ = world
    enable(fake, a, "A")
    s1, s2 = add_song(a, tmp_path, 1, "One", seconds=2.0), add_song(a, tmp_path, 2, "Two", seconds=1.0)
    size1, size2 = Path(s1.file_path).stat().st_size, Path(s2.file_path).stat().st_size
    monkeypatch.setattr(audio, "CHUNK", 8000)
    seen = []
    audio.sync_audio(a.session, a.user, drive_of(fake, a), progress=lambda p: seen.append(None if p is None else (p.direction, p.done, p.total, p.bytes_done, p.bytes_total, p.current)))
    puts = [r for r in fake.requests if r.startswith("PUT /upload/drive/v3/files/resumable")]
    assert len(puts) >= (size1 // 8000) + (size2 // 8000)  # 8 KB pieces here, 8 MB in real life
    ups = [x for x in seen if x]
    assert ups[0][:3] == ("up", 0, 2) and ups[-1][:5] == ("up", 2, 2, size1 + size2, size1 + size2) and seen[-1] is None
    assert all(x[3] <= x[4] for x in ups) and [x[3] for x in ups] == sorted(x[3] for x in ups)
    assert {f["appProperties"]["sha256"] for f in remote(fake)} == {s1.content_hash, s2.content_hash}


def test_an_interrupted_upload_goes_on_where_it_stopped(world, tmp_path, monkeypatch):
    fake, a, _ = world
    st = enable(fake, a, "A")
    song = add_song(a, tmp_path, 1, "Long", seconds=2.0)
    size = Path(song.file_path).stat().st_size
    monkeypatch.setattr(audio, "CHUNK", 8000)
    fake.fail_put_after = 20000  # the connection breaks after about 20 KB
    with pytest.raises(google.Offline):
        audio.sync_audio(a.session, a.user, drive_of(fake, a))
    a.session.refresh(st)
    saved = json.loads(st.audio_upload)
    assert saved["sha"] == song.content_hash and saved["size"] == size and remote(fake) == []
    sent_before = fake.put_bytes
    res = audio.sync_audio(a.session, a.user, drive_of(fake, a))
    assert res.uploaded == 1
    assert fake.put_bytes - sent_before < size - 15000  # it did not start from the beginning again
    assert remote(fake)[0]["content"] == Path(song.file_path).read_bytes()
    a.session.refresh(st)
    assert st.audio_upload is None


def test_a_vanished_upload_session_starts_again(world, tmp_path):
    fake, a, _ = world
    st = enable(fake, a, "A")
    song = add_song(a, tmp_path, 1)
    st.audio_upload = json.dumps({"sha": song.content_hash, "size": Path(song.file_path).stat().st_size, "url": "http://fake.drive/upload/drive/v3/files/resumable/gone"})
    a.session.commit()
    assert audio.sync_audio(a.session, a.user, drive_of(fake, a)).uploaded == 1 and len(remote(fake)) == 1


def test_a_full_drive_stops_the_uploads_and_the_downloads_still_run(world, tmp_path, monkeypatch):
    fake, a, b = world
    enable(fake, a, "A")
    enable(fake, b, "B")
    song = add_song(a, tmp_path, 1, "From A")
    audio.sync_audio(a.session, a.user, drive_of(fake, a))  # A's file is in the Drive already
    rnd(fake, a)
    rnd(fake, b)  # B knows the song, without its file
    add_song(b, tmp_path, 2, "From B", media="data/media-b")
    monkeypatch.setattr(env, "media_dir", str(tmp_path / "data/media-b"))
    fake.quota_full = True
    res = audio.sync_audio(b.session, b.user, drive_of(fake, b))
    st = cloud.get_state(b.session, b.user)
    assert st.audio_error == "quota" and res.uploaded == 0 and res.downloaded == 1  # B could not send, and still received A's song
    assert len(remote(fake)) == 1
    fake.quota_full = False
    res = audio.sync_audio(b.session, b.user, drive_of(fake, b))
    assert res.uploaded == 1 and cloud.get_state(b.session, b.user).audio_error is None and len(remote(fake)) == 2


def test_a_song_travels_from_one_server_to_the_other_and_becomes_playable(world, tmp_path, monkeypatch):
    fake, a, b = world
    enable(fake, a, "A")
    enable(fake, b, "B")
    song = add_song(a, tmp_path, 1, "Reise", "Band", seconds=2.0)
    audio.sync_audio(a.session, a.user, drive_of(fake, a))
    rnd(fake, a)
    rnd(fake, b)
    cloud_song = by_hash(b, song.content_hash)
    assert cloud_song.source == SongSource.cloud and not cloud_song.available and cloud_song.file_path is None
    media_b = tmp_path / "data/media-b"
    monkeypatch.setattr(env, "media_dir", str(media_b))
    seen = []
    res = audio.sync_audio(b.session, b.user, drive_of(fake, b), progress=lambda p: seen.append(None if p is None else (p.direction, p.done, p.total, p.bytes_done)))
    assert res.downloaded == 1 and seen[-1] is None and [x for x in seen if x][-1][:3] == ("down", 1, 1)
    b.session.refresh(cloud_song)
    assert (cloud_song.source, cloud_song.available) == (SongSource.import_, True)
    assert Path(cloud_song.file_path).parent == media_b.resolve() and Path(cloud_song.file_path).read_bytes() == Path(song.file_path).read_bytes()
    assert cloud_song.title == "Reise" and cloud_song.duration > 0 and not list((media_b / ".sync-tmp").glob("*"))  # the temp file is gone
    assert audio.sync_audio(b.session, b.user, drive_of(fake, b)).downloaded == 0


def test_a_file_that_is_not_the_one_its_hash_says_is_not_taken(world, tmp_path, monkeypatch):
    fake, a, b = world
    enable(fake, a, "A")
    enable(fake, b, "B")
    song = add_song(a, tmp_path, 1, "Wrong")
    audio.sync_audio(a.session, a.user, drive_of(fake, a))
    rnd(fake, a)
    rnd(fake, b)
    next(iter(remote(fake)))["content"] = b"RIFF not the song at all"
    audio._bad.clear()
    monkeypatch.setattr(env, "media_dir", str(tmp_path / "data/media-b"))
    res = audio.sync_audio(b.session, b.user, drive_of(fake, b))
    cs = by_hash(b, song.content_hash)
    assert res.downloaded == 0 and res.failed == [song.content_hash] and cs.source == SongSource.cloud and not cs.available
    assert not list((tmp_path / "data/media-b").rglob("*.wav"))  # nothing was adopted, and the temp file was removed
    assert audio.sync_audio(b.session, b.user, drive_of(fake, b)).failed == []  # not asked for again (until a restart)
    audio._bad.clear()


def test_switching_audio_off_stops_the_transfer(world, tmp_path, monkeypatch):
    fake, a, _ = world
    st = enable(fake, a, "A")
    add_song(a, tmp_path, 1, seconds=2.0)
    add_song(a, tmp_path, 2, seconds=1.0)
    monkeypatch.setattr(audio, "CHUNK", 8000)
    first = []

    def off_after_first_piece(p):
        if p and p.bytes_done > 0 and not first:
            first.append(1)
            st.audio_enabled = False  # the person switches it off (another session commits it)
            a.session.commit()

    res = audio.sync_audio(a.session, a.user, drive_of(fake, a), progress=off_after_first_piece)
    assert res.uploaded == 0 and remote(fake) == [] and first
    pieces = len([r for r in fake.requests if r.startswith("PUT /upload/drive/v3/files/resumable")])
    assert pieces <= 3  # it stopped after the piece in flight, it did not carry on with the rest of the file or the next one


def test_remove_audio_deletes_the_uploaded_files_and_turns_audio_off(world, tmp_path):
    fake, a, _ = world
    enable(fake, a, "A")
    add_song(a, tmp_path, 1)
    add_song(a, tmp_path, 2)
    audio.sync_audio(a.session, a.user, drive_of(fake, a))
    s = cloud.storage(drive_of(fake, a))
    assert s["audio_files"] == 2 and s["audio_bytes"] > 0 and s["chorus"] >= s["audio_bytes"]
    s = cloud.remove_audio(a.session, a.user, drive_of(fake, a))
    assert s["audio_files"] == 0 and remote(fake) == [] and not cloud.get_state(a.session, a.user).audio_enabled


def test_the_runner_runs_audio_after_the_round_and_exposes_the_progress(world, tmp_path):
    fake, a, _ = world
    enable(fake, a, "A")
    add_song(a, tmp_path, 1)
    runner = make_runner(fake, a, Clock())
    seen = []
    orig = runner._progress
    runner._progress = lambda uid, p: (seen.append(None if p is None else p.as_dict()), orig(uid, p))[1]
    runner.trigger(a.user.id)
    runner.tick()
    assert len(remote(fake)) == 1 and runner.progress == {}
    assert seen[0]["direction"] == "up" and seen[-1] is None


def test_status_carries_the_progress_and_the_quota_stop(drive_api_audio):
    api = drive_api_audio
    runner = api.runner
    from app.services.sync.audio import Progress

    uid = api.get("/api/auth/me").json()["user"]["id"]
    runner.progress[uid] = Progress("down", 3, 9, 64 * 1024 * 1024, 210 * 1024 * 1024, "Río de papel · 9 MB")
    s = api.get("/api/sync/status").json()
    assert s["audio"] == {"direction": "down", "done": 3, "total": 9, "bytes_done": 64 * 1024 * 1024, "bytes_total": 210 * 1024 * 1024, "current": "Río de papel · 9 MB"}
    assert s["audio_error"] is None
    runner.progress.clear()
    assert api.get("/api/sync/status").json()["audio"] is None


@pytest.fixture
def drive_api_audio(api, session, tmp_path, monkeypatch):
    from tests.test_sync_api import connected_and_keyed, drive_api  # noqa: F401
    from sqlalchemy.orm import sessionmaker
    from app.api.deps import get_google_http, get_sync_runner
    from app.main import app
    from tests.fake_drive import FakeGoogle
    from tests.test_accounts import sign_up
    from tests.test_sync_api import connect, poll_until_connected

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
    connected_and_keyed(api)
    return api


def test_a_piece_drive_only_partly_kept_is_sent_again_from_where_drive_says(world, tmp_path, monkeypatch):
    fake, a, _ = world
    enable(fake, a, "A")
    song = add_song(a, tmp_path, 1, "Half", seconds=1.0)
    monkeypatch.setattr(audio, "CHUNK", 4000)
    fake.short_accept = True  # every answer says "Range: bytes=0-N" with less than was sent (the fake refuses a piece that does not start at that offset)
    res = audio.sync_audio(a.session, a.user, drive_of(fake, a))
    assert res.uploaded == 1 and remote(fake)[0]["content"] == Path(song.file_path).read_bytes()


def test_audio_gives_way_to_a_round_that_is_due_and_comes_back(world, tmp_path, monkeypatch):
    fake, a, b = world
    enable(fake, a, "A")
    for i in range(3):
        add_song(a, tmp_path, i + 1, f"S{i}", seconds=1.0)
    monkeypatch.setattr(audio, "CHUNK", 4000)
    clock = Clock()
    runner = make_runner(fake, a, clock)
    runner.trigger(a.user.id)
    runner.tick()  # the round runs, then the audio pass
    assert len(remote(fake)) == 3

    # a person presses Sync now while files are moving: the audio pass stops after the piece in flight, the round runs first, the audio pass resumes
    for s in a.session.scalars(select(Song)):
        s.removed = False
    for f in list(fake.files.values()):
        if "sha256" in f["appProperties"]:
            del fake.files[f["id"]]
    runner.audio_pending.add(a.user.id)
    pressed = []
    orig = runner._progress

    def press(uid, p):
        if p is not None and p.bytes_done > 0 and not pressed:
            pressed.append(1)
            runner.trigger(uid)  # Sync now
        orig(uid, p)

    runner._progress = press
    runner.run_audio(a.user.id)
    assert pressed and len(remote(fake)) < 3  # it stopped early
    assert a.user.id in runner.audio_pending and a.user.id in runner.due  # and will come back after the round
    runner._progress = orig
    rounds = []
    import app.services.sync.cloud as cloud_mod

    real = cloud_mod.run_round
    monkeypatch.setattr(cloud_mod, "run_round", lambda *args, **kw: (rounds.append(1), real(*args, **kw))[1])
    runner.tick()
    assert rounds == [1] and len(remote(fake)) == 3  # the round ran first, then the audio pass finished the files


def test_audio_does_not_start_while_another_account_s_round_is_due(world, tmp_path):
    fake, a, _ = world
    enable(fake, a, "A")
    add_song(a, tmp_path, 1)
    clock = Clock()
    runner = make_runner(fake, a, clock)
    runner.due[999] = clock.t - 1  # somebody else's round is due (and has not run yet)
    runner.run_audio(a.user.id)
    assert remote(fake) == [] and a.user.id in runner.audio_pending  # the pass stopped at once and is kept for later
    del runner.due[999]
    runner.tick()
    assert len(remote(fake)) == 1
