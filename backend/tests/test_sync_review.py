"""Regression tests for the review of the sync branch: each class of bug has its own test, written against what the review found."""
import json
import time
from datetime import timedelta

import pytest
from sqlalchemy import select

from app.core.errors import AppError
from app.db.models import AppSetting, DictionaryEntry, DictionaryExample, Game, LyricLine, Lyrics, LyricsSource, Playlist, Song, SongSource, SyncTombstone, User
from app.services.settings import load_settings
from app.services.sync import backup, cloud, hlc, lyrics_fetch, track
from app.services.sync.apply import apply_state
from app.services.sync.export import build_records, build_state
from app.services.sync.hlc import EPOCH, LEGACY_DELETION
from app.services.sync.merge import merge_states
from app.services.sync.model import iso, new_state
from tests.test_sync_cloud import drive_of, link, rnd, world  # noqa: F401
from tests.test_sync_roundtrip import HASH_A, HASH_B, NOW, Device, by_hash, data_dir, devs, make_word  # noqa: F401

T = lambda n, d="z": f"2026-11-14T10:{n:02d}:00.000Z-0000-{d}"  # noqa: E731
KEY_A, KEY_B = "audio:" + HASH_A, "audio:" + HASH_B


def song_rec(at, **kw):
    return {"updated_at": at, "kind": "file", "title": "T", "artist": "A", "album": None, "language": "de", "language_source": "default", "lyrics_offset": 0.0, "duration": 5.0, "youtube_channel": None, "file_name": "x.mp3", **kw}


def state_with(d: Device, **records):
    s = build_state(d.session, d.user, "x")
    for kind, recs in records.items():
        s["records"][kind].update(recs)
    return s


def merged_from(d: Device, *remotes):
    return merge_states(build_state(d.session, d.user, "x"), list(remotes))


def remote_state(**records):
    s = new_state("remote-device")
    for kind, recs in records.items():
        s["records"][kind].update(recs)
    return s


# ---------- 2, 3, 14: what may come in ----------
def test_a_state_with_bad_records_is_applied_without_the_bad_ones(devs):
    a, _ = devs
    bad_settings = {"queue_fade_seconds": {"updated_at": T(1), "value": "five"}, "default_queue_difficulty": {"updated_at": T(1), "value": "nope"}, "queue_fade": {"updated_at": T(1), "value": True}}
    remote = remote_state(
        songs={
            KEY_A: song_rec(T(1), title="Good"),
            "audio:../../etc/passwd": song_rec(T(1)),  # a path in a song key
            "audio:" + "g" * 64: song_rec(T(1)),
            "youtube:short": song_rec(T(1), kind="youtube"),
            KEY_B: song_rec(T(1), title="x" * 400),  # too long for the column
        },
        settings=bad_settings,
        dictionary={"de:haus": {"updated_at": T(1), "language": "de", "word": "haus", "surface": "Haus", "suspended": "yes", "examples": [], "review": None}},
        games={"11111111-1111-1111-1111-111111111111": {"song_key": KEY_A, "language": "de", "difficulty": "easy", "mode": "choice", "started_at": "yesterday", "finished_at": "now", "score": "9", "correct_count": 1, "streak": 1, "multiplier": 1, "best_multiplier": 1}},
        profile={"me": {"updated_at": T(1), "display_name": "Ye", "daily_card_limit": -5, "translation_language": "en", "dictionary_mode": "wild"}},
    )
    res = apply_state(a.session, a.user, merged_from(a, remote))
    assert [s.content_hash for s in a.session.scalars(select(Song))] == [HASH_A]
    assert sorted(res.dropped) == sorted([
        "songs:" + KEY_B, "settings:queue_fade_seconds", "settings:default_queue_difficulty", "dictionary:de:haus",
        "games:11111111-1111-1111-1111-111111111111", "profile:me",
    ])  # (the malformed song keys never get this far: the merge drops them)
    cfg = load_settings(a.session)  # the settings still load: only the valid key was written
    assert cfg.queue_fade is True and cfg.queue_fade_seconds == 4 and cfg.default_queue_difficulty == "progressive"
    assert a.session.scalars(select(DictionaryEntry)).all() == [] and a.session.scalars(select(Game)).all() == []
    assert a.user.daily_card_limit == 0 and a.user.dictionary_mode == "auto"


def test_merge_drops_keys_that_are_not_song_keys_everywhere_they_appear(devs):
    a, _ = devs
    bad = "audio:../x"
    remote = remote_state(
        songs={bad: song_rec(T(1)), KEY_A: song_rec(T(1))}, lyrics={bad: {"updated_at": T(1), "source": "upload", "external_id": None, "is_synced": True, "lines": []}},
        timing={bad: {"updated_at": T(1), "times": None}}, playlists={"mix": {"updated_at": T(1), "name": "Mix", "songs": [bad, KEY_A]}},
        games={"22222222-2222-2222-2222-222222222222": {"song_key": bad, "language": "de", "difficulty": "easy", "mode": "choice", "started_at": "x", "finished_at": "y", "score": 1, "correct_count": 1, "streak": 1, "multiplier": 1, "best_multiplier": 1}},
    )
    remote["tombstones"]["songs"][bad] = T(2)
    m = merged_from(a, remote)
    assert list(m["records"]["songs"]) == [KEY_A] and m["records"]["lyrics"] == {} and m["records"]["timing"] == {} and m["records"]["games"] == {}
    assert m["records"]["playlists"]["mix"]["songs"] == [KEY_A] and m["tombstones"]["songs"] == {}


def test_a_damaged_backup_changes_nothing(devs, data_dir):
    a, b = devs
    make_word(b, "baum", translation="tree")
    b.song()
    doc = backup.export_backup(a.session, a.user)
    a.song()
    make_word(a)
    doc = json.loads(json.dumps(backup.export_backup(a.session, a.user)))
    for damage in (
        lambda d: d["tables"]["games"].append({"sync_key": "33333333-3333-3333-3333-333333333333", "song_key": KEY_A, "score": "lots", "started_at": "x", "finished_at": "y", "language": "de", "difficulty": "easy"}),
        lambda d: d["tables"]["songs"][0].update(language_source="bogus"),
        lambda d: d["tables"]["dictionary_entries"][0].update(suspended="maybe"),
        lambda d: d["tables"]["songs"][0].update(updated_at="not a stamp"),
        lambda d: d["tables"]["playlists"].append({"sync_key": "x", "name": "x", "songs": ["audio:nope"], "updated_at": T(1)}),
    ):
        broken = json.loads(json.dumps(doc))
        damage(broken)
        before = (len(b.session.scalars(select(DictionaryEntry)).all()), len(b.session.scalars(select(Song)).all()))
        with pytest.raises(AppError) as e:
            backup.restore_backup(b.session, b.user, broken)
        assert e.value.code == "invalid_backup"
        assert (len(b.session.scalars(select(DictionaryEntry)).all()), len(b.session.scalars(select(Song)).all())) == before  # nothing was touched
        assert b.session.scalars(select(SyncTombstone)).all() == []


def test_a_restore_that_fails_half_way_is_rolled_back(devs, data_dir, monkeypatch):
    a, b = devs
    word = make_word(b, "baum", translation="tree")
    doc = json.loads(json.dumps(backup.export_backup(a.session, a.user)))
    doc["tables"]["dictionary_entries"].append({"sync_key": "de:x", "updated_at": T(1), "language": "de", "word": "x", "surface": "X", "examples": [], "review": None})
    import app.services.sync.backup as bk

    def boom(*args, **kw):
        raise RuntimeError("the database went away")

    monkeypatch.setattr(bk, "apply_state", boom)
    with pytest.raises(RuntimeError):
        backup.restore_backup(b.session, b.user, doc)
    assert [e.word for e in b.session.scalars(select(DictionaryEntry))] == ["baum"]  # the words are still there, with no tombstone for them
    assert b.session.scalars(select(SyncTombstone)).all() == []


def test_a_game_id_that_belongs_to_another_account_does_not_break_the_apply(devs):
    a, _ = devs
    s = a.song()
    lyr = a.lyrics(s)
    other = User(username="second", display_name="Second")
    a.session.add(other)
    a.session.commit()
    pid = "44444444-4444-4444-4444-444444444444"
    a.session.add(Game(public_id=pid, user_id=other.id, song_id=s.id, lyrics_id=lyr.id, language="de", difficulty="easy", started_at=NOW, finished_at=NOW, score=3))
    a.session.commit()
    game = {"song_key": KEY_A, "language": "de", "difficulty": "easy", "mode": "choice", "started_at": iso(NOW), "finished_at": iso(NOW), "score": 3, "correct_count": 1, "streak": 1, "multiplier": 1, "best_multiplier": 1}
    res = apply_state(a.session, a.user, merged_from(a, remote_state(games={pid: game, "55555555-5555-5555-5555-555555555555": game})))
    assert res.games == 1 and {g.user_id for g in a.session.scalars(select(Game))} == {a.user.id, other.id}  # the unknown id came in, the other account's stayed its own


def test_restoring_a_backup_of_a_game_another_account_owns_works(devs, data_dir):
    a, b = devs
    s = a.song()
    lyr = a.lyrics(s)
    a.session.add(Game(user_id=a.user.id, song_id=s.id, lyrics_id=lyr.id, language="de", difficulty="easy", started_at=NOW, finished_at=NOW, score=70))
    a.session.commit()
    doc = backup.export_backup(a.session, a.user)
    b.song()
    pid = doc["tables"]["games"][0]["sync_key"]
    other = User(username="second", display_name="S")
    b.session.add(other)
    b.session.commit()
    bs = by_hash(b, HASH_A)
    bl = b.lyrics(bs)
    b.session.add(Game(public_id=pid, user_id=other.id, song_id=bs.id, lyrics_id=bl.id, language="de", difficulty="easy", started_at=NOW, finished_at=NOW, score=1))
    b.session.commit()
    backup.restore_backup(b.session, b.user, doc)  # no IntegrityError, and nothing half done
    assert b.session.scalars(select(Game).where(Game.user_id == b.user.id)).all() == [] and b.session.scalar(select(Game).where(Game.public_id == pid)).user_id == other.id


# ---------- 4: songs hidden before there were tombstones ----------
def test_a_song_hidden_before_sync_stays_hidden_against_a_never_edited_copy(devs):
    a, _ = devs
    s = a.song()
    s.removed = True
    a.session.query(SyncTombstone).delete()  # as it was before migration 0018: hidden, and nothing remembers it
    a.session.commit()
    assert build_records(a.session, a.user)[1]["songs"][KEY_A] == LEGACY_DELETION > EPOCH
    res = apply_state(a.session, a.user, merged_from(a, remote_state(songs={KEY_A: song_rec(EPOCH)})))
    assert by_hash(a, HASH_A).removed and res.songs_added == 0  # the other device's untouched copy does not bring it back
    assert a.session.scalars(select(SyncTombstone)).one().deleted_at == LEGACY_DELETION  # and the deletion is now a real row, which travels


def test_a_real_edit_elsewhere_brings_a_legacy_hidden_song_back(devs):
    a, _ = devs
    s = a.song()
    s.removed = True
    a.session.query(SyncTombstone).delete()
    a.session.commit()
    apply_state(a.session, a.user, merged_from(a, remote_state(songs={KEY_A: song_rec(T(1), title="Edited elsewhere")})))
    assert not by_hash(a, HASH_A).removed and by_hash(a, HASH_A).title == "Edited elsewhere"


def test_a_song_the_person_hid_is_not_brought_back_by_an_older_remote_record(devs):
    a, _ = devs
    s = a.song()
    s.title = "edited"
    a.session.commit()
    s.removed = True
    a.session.commit()
    deleted_at = a.session.scalar(select(SyncTombstone.deleted_at))
    older = song_rec(deleted_at.replace("T", "T")[:10] + "T00:00:00.000Z-0000-zzz")
    apply_state(a.session, a.user, merged_from(a, remote_state(songs={KEY_A: older})))
    assert by_hash(a, HASH_A).removed


# ---------- 5: placeholders ----------
def test_only_the_songs_current_lyrics_choice_is_fetched_or_switched_on(devs):
    a, _ = devs
    s = a.song()
    mine = a.lyrics(s, ("eins", "zwei"), LyricsSource.upload)  # chosen first
    stale = Lyrics(song=s, source=LyricsSource.lrclib, external_id="7", is_synced=True, is_active=False, sync_updated_at=T(1, "dev"))  # an old placeholder
    a.session.add(stale)
    a.session.commit()
    mine.sync_updated_at = T(5, "dev")  # the upload is the newer choice
    a.session.commit()
    assert lyrics_fetch.pending_ids(a.session) == []
    calls = []

    class Client:
        def get_by_id(self, i):
            calls.append(i)
            return {"id": i, "artistName": "A", "trackName": "T", "albumName": "", "duration": 5, "instrumental": False, "syncedLyrics": "[00:01.00] x", "plainLyrics": ""}

    a.session.add(AppSetting(key="lyrics_service_url", value=json.dumps("http://x/api")))
    a.session.commit()
    assert lyrics_fetch.fill_lyrics(a.session, Client(), [stale.id]) == 0 and calls == []  # (even when asked for it by id)
    a.session.refresh(mine)
    assert mine.is_active and not stale.is_active
    stale.sync_updated_at = T(9, "dev")  # now the placeholder IS the newest choice
    a.session.commit()
    assert lyrics_fetch.pending_ids(a.session) == [stale.id]
    assert lyrics_fetch.fill_lyrics(a.session, Client(), [stale.id]) == 1 and calls == [7]
    a.session.refresh(stale)
    assert stale.is_active and [l.text for l in stale.lines] == ["x"]


# ---------- 6: machine-made changes ----------
def test_what_the_app_finds_by_itself_is_stamped_as_the_oldest_thing_and_what_a_person_does_is_not(devs):
    a, _ = devs
    s = a.song()
    with track.machine_made(a.session):  # a lookup attaches lyrics and detects the language
        auto = a.lyrics(s)
        s.language, s.language_source = "fr", "detected"
        a.session.commit()
    assert auto.sync_updated_at is None and s.sync_updated_at is None
    side = a.lyrics(s, ("a",), LyricsSource.sidecar)
    assert side.sync_updated_at is None  # a file next to the audio is not a choice either
    manual = a.lyrics(s, ("hand", "made"), LyricsSource.upload)
    assert manual.sync_updated_at is not None
    s.language, s.language_source = "de", "manual"
    a.session.commit()
    assert s.sync_updated_at is not None
    stamp = s.sync_updated_at
    s.language, s.language_source = "fr", "detected"  # detection later: still not an edit
    a.session.commit()
    assert s.sync_updated_at == stamp
    s.lyrics_offset = 1.5  # a person tuned the timing
    a.session.commit()
    assert s.sync_updated_at > stamp
    stamp = s.sync_updated_at
    s.lyrics_offset = 0.0  # reset because other lyrics arrived
    a.lyrics(s, ("other",), LyricsSource.upload)
    new = Lyrics(song=s, source=LyricsSource.upload, is_synced=True, is_active=True)
    a.session.add(new)
    s.lyrics_offset = 0.0
    a.session.commit()
    assert s.sync_updated_at >= stamp


def test_a_lookup_cannot_beat_a_manual_choice_made_earlier_on_another_device(devs):
    a, b = devs
    sa, sb = a.song(), b.song()
    manual = a.lyrics(sa, ("mine", "own"), LyricsSource.upload)  # a person chose these on a
    time.sleep(0.01)
    with track.machine_made(b.session):  # b's lookup finds lyrics later
        b.lyrics(sb, ("found",), LyricsSource.lrclib, external_id="9")
    for d, other in ((a, b), (b, a)):
        d.sync_from(other)
    ra = [l.text for l in a.session.scalars(select(Lyrics).where(Lyrics.is_active.is_(True))).one().lines]
    rb = [l.text for l in b.session.scalars(select(Lyrics).where(Lyrics.is_active.is_(True))).one().lines]
    assert ra == rb == ["mine", "own"]


def test_two_never_edited_records_with_different_content_converge(devs):
    a, b = devs
    sa, sb = a.song(), b.song()
    with track.machine_made(a.session):
        a.lyrics(sa, ("from a",), LyricsSource.upload)
    with track.machine_made(b.session):
        b.lyrics(sb, ("from b",), LyricsSource.upload)
    sa.title, sb.title = "Same", "Same"
    for _ in range(2):
        a.sync_from(b)
        b.sync_from(a)
    texts = lambda d: [l.text for l in d.session.scalars(select(Lyrics).where(Lyrics.is_active.is_(True))).one().lines]  # noqa: E731
    assert texts(a) == texts(b)  # they were not left each with its own (equal stamps used to be skipped by apply)


def test_what_was_made_before_sync_gets_stamps_when_the_first_round_runs(world):
    fake, a, _ = world
    st = link(fake, a, "A")
    st.legacy_stamped = False
    s = a.song()
    s.language_source, s.lyrics_offset = "manual", 0.5
    s.lyrics_times_edited, s.lyrics_times_edited_at = json.dumps([1.0]), NOW
    word = make_word(a)
    pl = Playlist(user_id=a.user.id, name="Old")
    a.session.add(pl)
    a.session.add(Lyrics(song=s, source=LyricsSource.upload, is_synced=True, is_active=True))
    a.session.add(Lyrics(song=s, source=LyricsSource.lrclib, external_id="3", is_synced=True, is_active=False))
    a.session.commit()
    a.session.query(Song).update({"sync_updated_at": None, "sync_timing_at": None})
    a.session.query(DictionaryEntry).update({"sync_updated_at": None})
    a.session.query(Playlist).update({"sync_updated_at": None})
    a.session.query(Lyrics).update({"sync_updated_at": None})
    a.session.commit()
    rnd(fake, a)
    a.session.expire_all()
    assert by_hash(a, HASH_A).sync_updated_at and by_hash(a, HASH_A).sync_timing_at.startswith("2026-11-14T09:00")  # the timing edit keeps the time it was saved
    assert word.sync_updated_at and pl.sync_updated_at
    lyr = {r.source: r.sync_updated_at for r in a.session.scalars(select(Lyrics))}
    assert lyr[LyricsSource.upload] and lyr[LyricsSource.lrclib] is None  # what the person uploaded counts; what a lookup found does not
    assert cloud.get_state(a.session, a.user).legacy_stamped


# ---------- 7: the clock after a restart ----------
def test_the_clock_never_goes_below_what_the_database_already_holds(devs):
    a, _ = devs
    s = a.song()
    s.title = "edited"
    a.session.commit()
    stored = s.sync_updated_at
    hlc._clocks.clear()  # a new process: no clock remembers anything
    track._seeded.clear()
    future = hlc.format_stamp(int((time.time() + 3600) * 1000), 7, a.id)  # a stamp from a device whose clock is an hour ahead was merged yesterday
    s.sync_updated_at = future
    a.session.commit()
    s.title = "edited again"
    a.session.commit()
    assert s.sync_updated_at > future > stored


# ---------- 8: changes made while the files were downloading ----------
def test_an_edit_made_during_the_download_is_not_overwritten_by_an_older_remote_value(devs):
    a, _ = devs
    s = a.song()
    s.title = "first"
    a.session.commit()
    remote = remote_state(songs={KEY_A: song_rec(T(1), title="remote, older than the edit below")})
    merged = merged_from(a, remote)  # built from the state before the edit
    time.sleep(0.01)
    s.title = "edited while downloading"
    a.session.commit()
    stamp = s.sync_updated_at
    # (the merged record was built when the local stamp was older than the remote one: it carries the remote's title)
    merged["records"]["songs"][KEY_A] = song_rec(T(1), title="remote, older than the edit below")
    apply_state(a.session, a.user, merged)
    assert by_hash(a, HASH_A).title == "edited while downloading" and by_hash(a, HASH_A).sync_updated_at == stamp


def test_a_row_deleted_during_the_download_is_not_created_again_and_its_tombstone_stays(devs):
    a, b = devs
    word = make_word(a)
    b.sync_from(a)
    merged = merged_from(b, build_state(a.session, a.user, "a"))  # b is about to apply a state that has the word
    gone = b.session.scalar(select(DictionaryEntry))
    b.session.delete(gone)  # ... and the person deletes the word meanwhile
    b.session.commit()
    t = b.session.scalar(select(SyncTombstone.deleted_at))
    apply_state(b.session, b.user, merged)
    assert b.session.scalars(select(DictionaryEntry)).all() == []
    assert b.session.scalar(select(SyncTombstone.deleted_at)) == t  # the newer deletion was not dropped as if the merge had outweighed it


def test_a_playlist_deleted_during_the_download_is_not_created_again(devs):
    a, b = devs
    p = Playlist(user_id=a.user.id, name="Mix")
    a.session.add(p)
    a.session.commit()
    b.sync_from(a)
    merged = merged_from(b, build_state(a.session, a.user, "a"))
    b.session.delete(b.session.scalar(select(Playlist)))
    b.session.commit()
    apply_state(b.session, b.user, merged)
    assert b.session.scalars(select(Playlist)).all() == []


# ---------- 9: MySQL's collation ----------
def test_the_key_columns_are_binary_on_mysql():
    from sqlalchemy.dialects import mysql

    d = mysql.dialect()
    assert "utf8mb4_bin" in SyncTombstone.__table__.c.sync_key.type.compile(dialect=d)
    assert "utf8mb4_bin" in DictionaryEntry.__table__.c.word.type.compile(dialect=d)
    from sqlalchemy.dialects import sqlite

    assert "COLLATE" not in SyncTombstone.__table__.c.sync_key.type.compile(dialect=sqlite.dialect())


# ---------- 10: no write lock across the network ----------
def test_nothing_is_pending_in_the_database_while_the_network_is_used(world):
    fake, a, b = world
    link(fake, a, "A")
    link(fake, b, "B")
    a.song()
    make_word(a)
    rnd(fake, a)
    seen = []
    conn = b.session.connection().connection.driver_connection
    inner = fake.transport()

    def spy(request):
        seen.append((request.method, request.url.path, conn.in_transaction, bool(b.session.new or b.session.dirty or b.session.deleted)))
        return inner.handle_request(request)

    import httpx

    drive = cloud.make_drive(cloud.get_state(b.session, b.user), httpx.Client(transport=httpx.MockTransport(spy)), sleep=lambda s: None)
    cloud.run_round(b.session, b.user, drive)
    assert len(seen) >= 4
    assert [x for x in seen if x[2] or x[3]] == []  # no open write transaction and no pending change at any request


# ---------- 12: examples ----------
def test_adding_or_removing_an_example_changes_the_word(devs):
    a, b = devs
    e = make_word(a)
    first = e.sync_updated_at
    time.sleep(0.005)
    e.examples.append(DictionaryExample(song_id=None, sentence="A new sentence"))
    a.session.commit()
    second = e.sync_updated_at
    assert second > first
    time.sleep(0.005)
    a.session.delete(e.examples[0])
    a.session.commit()
    a.session.refresh(e)
    assert e.sync_updated_at > second
    b.sync_from(a)
    assert [x.sentence for x in b.session.scalar(select(DictionaryEntry)).examples] == [x.sentence for x in e.examples]  # the examples really travel with the new stamp


# ---------- two Chorus accounts on one server, one Google account ----------
def test_two_accounts_on_one_server_linking_one_google_account_keep_separate_device_files(world):
    from types import SimpleNamespace

    fake, a, _ = world
    second = User(username="second", display_name="Second")
    a.session.add(second)
    a.session.commit()
    b = SimpleNamespace(session=a.session, user=second)  # the same server (one database), another account
    link(fake, a, "Server")
    link(fake, b, "Server")
    s = a.song()
    s.title = "From first"
    a.session.commit()
    word = make_word(a, "haus")
    ra = rnd(fake, a)
    rb = rnd(fake, b)
    files = fake.named("chorus-sync/v1/devices/")
    ids = sorted(f["appProperties"]["deviceId"] for f in files)
    assert len(files) == 2 and ids[0] != ids[1] and sorted(i.rsplit("-", 1)[1] for i in ids) == sorted([str(a.user.id), str(second.id)])
    assert {i.split("-")[0] for i in ids} == {track.device_id(a.session)}  # one server, two accounts
    assert ra.pushed and rb.pushed and rb.pulled == 1  # the second account saw the first one's file as somebody else's, not its own
    # the first account's words are not the second account's own: they come in as a merge of data from "another device" and belong to the second account
    assert a.session.scalar(select(DictionaryEntry).where(DictionaryEntry.user_id == second.id)).word == "haus"
    mine = {st.user_id: st.device_id for st in a.session.scalars(select(cloud.SyncState))}
    assert mine[a.user.id] != mine[second.id] and mine[a.user.id].endswith(f"-{a.user.id}")
    devices = cloud.list_devices(drive_of(fake, a), cloud.get_state(a.session, a.user))
    assert [d["this_device"] for d in devices] == [True, False]  # each account knows which file is its own
    # a change by the second account reaches the first and never overwrites its file
    time.sleep(0.01)
    b.session.scalar(select(DictionaryEntry).where(DictionaryEntry.user_id == second.id)).translation = "home"
    b.session.commit()
    first_file = next(f for f in fake.named("chorus-sync/v1/devices/") if f["appProperties"]["deviceId"] == mine[a.user.id])["content"]
    rnd(fake, b)
    assert next(f for f in fake.named("chorus-sync/v1/devices/") if f["appProperties"]["deviceId"] == mine[a.user.id])["content"] == first_file
    assert rnd(fake, a).pulled == 1
    a.session.refresh(word)
    assert word.translation == "home"
