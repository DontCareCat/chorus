import json
import time
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.deps import current_user
from app.core.config import settings as env
from app.core.errors import AppError
from app.db.database import Base, get_session
from app.db.models import (
    AppSetting, DictionaryEntry, DictionaryExample, Game, LyricLine, Lyrics, LyricsSource, Playlist, PlaylistSong, Song, SongSource, SyncTombstone, User,
)
from app.main import app
from app.services.settings import load_settings, save_settings
from app.services.sync import backup
from app.services.sync.apply import apply_state
from app.services.sync.export import build_state
from app.services.sync.merge import merge_states
from app.services.sync.track import device_id

NOW = datetime(2026, 11, 14, 9, 0, tzinfo=timezone.utc)
HASH_A, HASH_B = "a1" * 32, "b2" * 32


class Device:
    """One fresh database standing for one device (with one account)."""

    def __init__(self):
        self.engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        event.listen(self.engine, "connect", lambda c, _: c.execute("PRAGMA foreign_keys=ON"))
        Base.metadata.create_all(self.engine)
        self.session = sessionmaker(bind=self.engine, expire_on_commit=False)()
        self.user = User(username="ye", display_name="Ye")
        self.session.add(self.user)
        self.session.commit()
        self.id = device_id(self.session)
        self.session.commit()

    def song(self, content_hash=HASH_A, title="Du hast", **kw) -> Song:
        s = Song(title=title, artist="Rammstein", duration=200.0, language="de", source=SongSource.upload, file_path=f"/m/{content_hash}.mp3", file_name="a.mp3",
                 content_hash=content_hash, available=True, **kw)
        self.session.add(s)
        self.session.commit()
        return s

    def lyrics(self, song, lines=("Du hast", "mich gefragt"), source=LyricsSource.lrclib, external_id="7") -> Lyrics:
        row = Lyrics(source=source, external_id=external_id if source == LyricsSource.lrclib else None, is_synced=True, is_active=True)
        row.lines = [LyricLine(sequence=i, start_time=float(i), end_time=float(i + 1), text=t) for i, t in enumerate(lines)]
        for old in list(song.lyrics):
            old.is_active = False
        row.song = song
        self.session.add(row)
        self.session.commit()
        return row

    def state(self) -> dict:
        return build_state(self.session, self.user, "dev")

    def sync_from(self, *others: "Device"):
        """One sync round: merge the others' states into this device, as the runner will."""
        merged = merge_states(self.state(), [json.loads(json.dumps(o.state())) for o in others])  # through JSON, as a file would
        return apply_state(self.session, self.user, merged)


@pytest.fixture
def devs():
    a, b = Device(), Device()
    yield a, b
    for d in (a, b):
        d.session.close()
        d.engine.dispose()


def by_hash(d: Device, h: str) -> Song:
    return d.session.scalar(select(Song).where(Song.content_hash == h))


def test_device_ids_differ_and_stay(devs):
    a, b = devs
    assert a.id != b.id and device_id(a.session) == a.id


def test_new_songs_are_not_stamped_but_edits_are(devs):
    a, _ = devs
    s = a.song()
    assert s.sync_updated_at is None
    s.title = "Du hast (live)"
    a.session.commit()
    first = s.sync_updated_at
    assert first and first.endswith(a.id)
    s.artist = "R"
    a.session.commit()
    assert s.sync_updated_at > first
    s.cover_source = "none"  # not a synced field
    a.session.commit()
    assert s.sync_timing_at is None


def test_songs_metadata_lyrics_timing_and_games_travel(devs):
    a, b = devs
    s = a.song()
    s.title, s.language = "Du Hast", "de"
    a.session.commit()
    a.lyrics(s)
    s.lyrics_times_edited, s.lyrics_times_edited_at = json.dumps([0.5, 1.5]), NOW
    a.session.commit()
    lyr = a.session.scalar(select(Lyrics))
    a.session.add(Game(user_id=a.user.id, song_id=s.id, lyrics_id=lyr.id, language="de", difficulty="easy", mode="typing", started_at=NOW, finished_at=NOW + timedelta(minutes=3),
                       score=90, correct_count=9, streak=3, multiplier=2, best_multiplier=4))
    a.session.add(Game(user_id=a.user.id, song_id=s.id, lyrics_id=lyr.id, language="de", difficulty="easy", started_at=NOW))  # unfinished: stays home
    a.session.commit()
    uploaded = a.song(HASH_B, "Upload lyrics")
    a.lyrics(uploaded, ("eins", "zwei"), LyricsSource.upload)

    res = b.sync_from(a)
    assert res.songs_added == 2 and res.games == 1
    cloud = by_hash(b, HASH_A)
    assert (cloud.source, cloud.available, cloud.file_path) == (SongSource.cloud, False, None)
    assert (cloud.title, cloud.lyrics_offset) == ("Du Hast", 0.0)
    assert json.loads(cloud.lyrics_times_edited) == [0.5, 1.5] and cloud.sync_timing_at == s.sync_timing_at
    lrclib_row = b.session.scalars(select(Lyrics).where(Lyrics.song_id == cloud.id)).one()
    assert lrclib_row.external_id == "7" and lrclib_row.lines == [] and not lrclib_row.is_active  # fetched by the runner later
    assert res.lyrics_to_fetch == [lrclib_row.id]
    up = b.session.scalars(select(Lyrics).where(Lyrics.song_id == by_hash(b, HASH_B).id)).one()
    assert [l.text for l in up.lines] == ["eins", "zwei"] and up.is_active
    g = b.session.scalars(select(Game)).one()
    assert (g.score, g.mode, g.user_id, g.finished_at) == (90, "typing", b.user.id, NOW + timedelta(minutes=3))

    again = b.sync_from(a)  # idempotent
    assert (again.songs_added, again.games, again.songs_updated) == (0, 0, 0)
    assert b.state()["records"]["songs"] == a.state()["records"]["songs"]


def test_chosen_lrclib_lyrics_are_attached_once_lines_are_here(devs):
    a, b = devs
    s = a.song()
    a.lyrics(s)
    b.sync_from(a)
    cloud = by_hash(b, HASH_A)
    row = b.session.scalars(select(Lyrics).where(Lyrics.song_id == cloud.id)).one()
    row.lines = [LyricLine(sequence=0, start_time=0.0, end_time=1.0, text="Du hast")]  # the runner's fetch
    row.is_active = True
    b.session.commit()
    assert b.sync_from(a).lyrics_to_fetch == []


def test_games_wait_for_lyrics(devs):
    a, b = devs
    s = a.song()
    lyr = a.lyrics(s)
    a.session.add(Game(user_id=a.user.id, song_id=s.id, lyrics_id=lyr.id, language="de", difficulty="easy", started_at=NOW, finished_at=NOW, score=5))
    a.session.commit()
    state = a.state()
    del state["records"]["lyrics"]  # a state that has the game but not (yet) the lyrics
    res = apply_state(b.session, b.user, merge_states(b.state(), [state]))
    assert res.games == 0 and res.games_waiting == 1
    assert b.sync_from(a).games == 1


def test_edits_on_either_side_merge_by_clock(devs):
    a, b = devs
    a.song(), b.song()
    sa, sb = by_hash(a, HASH_A), by_hash(b, HASH_A)
    sa.title = "from a"
    a.session.commit()
    time.sleep(0.01)  # two devices' clocks in the same millisecond tie and the device id decides: the second edit must really be later
    sb.title = "from b"  # later: wins
    b.session.commit()
    a.sync_from(b)
    b.sync_from(a)
    assert by_hash(a, HASH_A).title == by_hash(b, HASH_A).title == "from b"
    assert by_hash(a, HASH_A).sync_updated_at == by_hash(b, HASH_A).sync_updated_at
    sa = by_hash(a, HASH_A)
    sa.title = "a again"  # the clock saw b's stamp when merging: this is later
    a.session.commit()
    b.sync_from(a)
    assert by_hash(b, HASH_A).title == "a again"


def test_song_removal_travels_and_an_edit_after_it_brings_it_back(devs):
    a, b = devs
    a.song(), b.song()
    a.sync_from(b)
    sa = by_hash(a, HASH_A)
    sa.removed = True
    a.session.commit()
    t = a.session.scalars(select(SyncTombstone)).one()
    assert (t.entity, t.user_id, t.sync_key) == ("songs", None, "audio:" + HASH_A)
    b.sync_from(a)
    assert by_hash(b, HASH_A).removed
    assert b.session.scalars(select(SyncTombstone)).one().deleted_at == t.deleted_at  # it keeps travelling
    # the person adds the file again on b: the song is back there, and then on a
    sb = by_hash(b, HASH_A)
    sb.removed = False
    b.session.commit()
    assert b.session.scalars(select(SyncTombstone)).all() == []
    a.sync_from(b)
    assert not by_hash(a, HASH_A).removed and a.session.scalars(select(SyncTombstone)).all() == []


def test_deleted_song_row_leaves_a_tombstone(devs):
    a, _ = devs
    s = a.song()
    a.session.delete(s)
    a.session.commit()
    assert a.session.scalars(select(SyncTombstone.sync_key)).all() == ["audio:" + HASH_A]


def test_cloud_song_becomes_playable_when_the_file_is_added(devs, tmp_path):
    from app.services.library.scanner import register_song
    from tests.conftest import make_wav

    a, b = devs
    wav = make_wav(tmp_path / "x.wav")
    from app.services.library.storage import sha256_file

    h = sha256_file(wav)
    a.song(h, "Cloud title")
    b.sync_from(a)
    assert by_hash(b, h).source == SongSource.cloud
    song, created = register_song(b.session, wav, SongSource.upload, "de", tmp_path / "media")
    assert not created and song.id == by_hash(b, h).id
    assert (song.source, song.available, song.title) == (SongSource.upload, True, "Cloud title") and song.file_path


def make_word(d: Device, word="haus", reviewed=None, translation="house", song=None):
    e = DictionaryEntry(user_id=d.user.id, language="de", word=word, surface=word.title(), translation=translation, translation_language="en", pos="noun", source="game",
                        last_reviewed_at=reviewed, reps=1 if reviewed else 0, interval_seconds=600 if reviewed else 0, due_at=reviewed + timedelta(minutes=10) if reviewed else None)
    if song is not None:
        e.examples = [DictionaryExample(song_id=song.id, sentence="Du hast ein Haus", audio_start=1.0, audio_end=2.5)]
    e.examples.append(DictionaryExample(song_id=None, sentence="Mein Haus", translation="My house"))
    d.session.add(e)
    d.session.commit()
    return e


def test_dictionary_with_review_state_and_examples(devs):
    a, b = devs
    s = a.song()
    ea = make_word(a, reviewed=NOW, song=s)
    res = b.sync_from(a)
    eb = b.session.scalar(select(DictionaryEntry))
    assert res.words == 1 and (eb.word, eb.translation, eb.reps, eb.interval_seconds) == ("haus", "house", 1, 600)
    assert eb.last_reviewed_at == NOW and eb.due_at == NOW + timedelta(minutes=10) and eb.user_id == b.user.id
    assert [(x.sentence, x.song_id is not None) for x in eb.examples] == [("Du hast ein Haus", True), ("Mein Haus", False)]
    # b edits the text later, a reviews the word again later still: text from b, schedule from a
    time.sleep(0.01)
    eb.translation = "home"
    b.session.commit()
    ea.last_reviewed_at, ea.reps, ea.interval_seconds = NOW + timedelta(days=1), 2, 86400
    a.session.commit()
    a.sync_from(b)
    b.sync_from(a)
    for d in (a, b):
        e = d.session.scalar(select(DictionaryEntry))
        assert (e.translation, e.reps, e.interval_seconds) == ("home", 2, 86400)
    assert ea.sync_updated_at == a.session.scalar(select(DictionaryEntry)).sync_updated_at  # reviewing did not touch the text's stamp


def test_reviewing_a_word_does_not_stamp_its_text(devs):
    a, _ = devs
    e = make_word(a)
    stamp = e.sync_updated_at
    assert stamp
    e.reps, e.last_reviewed_at = 3, NOW
    a.session.commit()
    assert e.sync_updated_at == stamp
    e.suspended = True
    a.session.commit()
    assert e.sync_updated_at > stamp


def test_word_deletion_travels_and_renaming_leaves_a_tombstone(devs):
    a, b = devs
    make_word(a), make_word(a, "baum", translation="tree")
    b.sync_from(a)
    a.session.delete(a.session.scalar(select(DictionaryEntry).where(DictionaryEntry.word == "haus")))
    a.session.commit()
    b.sync_from(a)
    assert [e.word for e in b.session.scalars(select(DictionaryEntry))] == ["baum"]
    e = a.session.scalar(select(DictionaryEntry))
    e.word = "bäume"
    a.session.commit()
    keys = {(t.entity, t.sync_key) for t in a.session.scalars(select(SyncTombstone))}
    assert ("dictionary", "de:baum") in keys and ("dictionary", "de:haus") in keys and ("dictionary", "de:bäume") not in keys
    b.sync_from(a)
    assert [e.word for e in b.session.scalars(select(DictionaryEntry))] == ["bäume"]


def test_playlists_membership_order_rename_and_delete(devs):
    a, b = devs
    s1, s2 = a.song(), a.song(HASH_B, "Zwei")
    p = Playlist(user_id=a.user.id, name="Rock")
    a.session.add(p)
    a.session.commit()
    a.session.add_all([PlaylistSong(playlist_id=p.id, song_id=s2.id, position=0), PlaylistSong(playlist_id=p.id, song_id=s1.id, position=1)])
    a.session.commit()
    b.sync_from(a)
    pb = b.session.scalar(select(Playlist))
    order = [by_key.title for by_key in (b.session.get(Song, ps.song_id) for ps in b.session.scalars(select(PlaylistSong).order_by(PlaylistSong.position)))]
    assert (pb.name, order) == ("Rock", ["Zwei", "Du hast"])
    # a removes a member (a bulk delete as the route does it, then the touch of the playlist)
    from sqlalchemy import delete

    a.session.execute(delete(PlaylistSong).where(PlaylistSong.song_id == s2.id))
    p.updated_at = NOW + timedelta(days=1)
    a.session.commit()
    b.sync_from(a)
    assert b.session.scalars(select(PlaylistSong)).all().__len__() == 1
    p.name = "Metal"
    a.session.commit()
    b.sync_from(a)
    assert [x.name for x in b.session.scalars(select(Playlist))] == ["Metal"]
    a.session.execute(delete(PlaylistSong))
    a.session.delete(p)
    a.session.commit()
    b.sync_from(a)
    assert b.session.scalars(select(Playlist)).all() == [] and b.session.scalars(select(PlaylistSong)).all() == []


def test_settings_per_key_and_device_only_keys_stay(devs):
    a, b = devs
    cfg = load_settings(a.session)
    cfg.queue_fade, cfg.library_dirs = True, ["/home/a/Music"]
    save_settings(a.session, cfg)
    stamped = {r.key for r in a.session.scalars(select(AppSetting)) if r.sync_updated_at}
    assert stamped == {"queue_fade"}  # saving every key again only stamps the one that changed
    b.sync_from(a)
    got = load_settings(b.session)
    assert got.queue_fade is True and got.library_dirs == []
    assert b.session.get(AppSetting, "library_dirs") is None


def test_profile_travels(devs):
    a, b = devs
    a.user.daily_card_limit, a.user.translation_language = 15, "ru"
    a.session.commit()
    b.sync_from(a)
    assert (b.user.daily_card_limit, b.user.translation_language) == (15, "ru")


def test_user_removal_needs_no_tombstones(devs):
    from app.services.accounts import auth

    a, _ = devs
    make_word(a)
    auth.delete_user(a.session, a.user)
    assert a.session.scalars(select(SyncTombstone)).all() == []


# ---------- backup ----------
def populate(d: Device):
    s = d.song()
    s.title = "Du Hast (edited)"
    d.session.commit()
    lyr = d.lyrics(s)
    s.lyrics_times_edited, s.lyrics_times_edited_at = json.dumps([0.25, 1.25]), NOW
    d.session.add(Game(user_id=d.user.id, song_id=s.id, lyrics_id=lyr.id, language="de", difficulty="hard", started_at=NOW, finished_at=NOW, score=70, correct_count=7))
    make_word(d, reviewed=NOW, song=s)
    p = Playlist(user_id=d.user.id, name="Morning")
    d.session.add(p)
    d.session.commit()
    d.session.add(PlaylistSong(playlist_id=p.id, song_id=s.id, position=0))
    cfg = load_settings(d.session)
    cfg.queue_autoplay = False
    save_settings(d.session, cfg)
    d.user.daily_card_limit = 12
    d.session.commit()


@pytest.fixture
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(env, "media_dir", str(tmp_path / "data" / "media"))
    return tmp_path / "data"


def test_backup_roundtrip_to_a_fresh_database(devs, data_dir):
    a, b = devs
    populate(a)
    doc = json.loads(json.dumps(backup.export_backup(a.session, a.user)))
    assert {"format", "schema", "createdAt", "profile", "tables"} <= set(doc) and doc["format"] == "chorus-backup"
    assert all("sync_key" in r for rows in doc["tables"].values() for r in rows) and "id" not in doc["tables"]["songs"][0]
    res = backup.restore_backup(b.session, b.user, backup.read_backup(json.dumps(doc).encode()))
    assert (res["songs"], res["games"], res["words"], res["playlists"]) == (1, 1, 1, 1)
    cloud = by_hash(b, HASH_A)
    assert cloud.title == "Du Hast (edited)" and json.loads(cloud.lyrics_times_edited) == [0.25, 1.25]
    lyr = b.session.scalars(select(Lyrics)).one()
    assert [l.text for l in lyr.lines] == ["Du hast", "mich gefragt"] and lyr.is_active  # a backup stands alone: LRCLIB lines are in it
    assert b.session.scalar(select(Game)).score == 70
    e = b.session.scalar(select(DictionaryEntry))
    assert (e.last_reviewed_at, e.reps, len(e.examples)) == (NOW, 1, 2)
    assert b.session.scalar(select(Playlist)).name == "Morning" and b.session.scalars(select(PlaylistSong)).one().song_id == cloud.id
    assert load_settings(b.session).queue_autoplay is False and b.user.daily_card_limit == 12


def test_restore_replaces_the_accounts_data_saves_a_copy_and_stamps_it_new(devs, data_dir):
    a, b = devs
    populate(a)
    doc = backup.export_backup(a.session, a.user)
    populate(b)
    make_word(b, "baum", translation="tree")
    make_word(b, "alt")
    c = Device()
    c.sync_from(a)
    make_word(c, "baum", translation="tree")  # (c still has the old data)
    res = backup.restore_backup(b.session, b.user, json.loads(json.dumps(doc)))
    assert sorted(e.word for e in b.session.scalars(select(DictionaryEntry))) == ["haus"]
    saved = data_dir / "backups" / res["saved_as"]
    before = json.loads(saved.read_text())
    assert len(before["tables"]["dictionary_entries"]) == 3  # what was there is in the copy
    tomb = {(t.entity, t.sync_key) for t in b.session.scalars(select(SyncTombstone))}
    assert ("dictionary", "de:baum") in tomb and ("dictionary", "de:alt") in tomb and ("dictionary", "de:haus") not in tomb
    # the restore counts as a change made now: a device that still has the old data follows it
    c.sync_from(b)
    assert sorted(e.word for e in c.session.scalars(select(DictionaryEntry))) == ["haus"]
    c.session.close()


def test_backup_errors(devs, data_dir):
    a, _ = devs
    for raw in (b"not json", b"[]", json.dumps({"format": "other", "tables": {}}).encode()):
        with pytest.raises(AppError) as e:
            backup.read_backup(raw)
        assert e.value.code == "invalid_backup"
    doc = backup.export_backup(a.session, a.user)
    with pytest.raises(AppError) as e:
        backup.read_backup(json.dumps({**doc, "schema": 99}).encode())
    assert e.value.code == "backup_too_new"
    with pytest.raises(AppError) as e:
        backup.read_backup(json.dumps({**doc, "platform": "android"}).encode())
    assert e.value.code == "backup_other_platform"
    broken = {**doc, "tables": {**doc["tables"], "songs": [{"sync_key": "audio:x"}]}}
    with pytest.raises(AppError) as e:
        backup.restore_backup(a.session, a.user, broken)
    assert e.value.code == "invalid_backup" and not (data_dir / "backups").exists()  # nothing was touched


def test_backup_api_download_and_restore(api, data_dir, tmp_path):
    from tests.test_api_games import make_wav, upload
    import gzip

    song = upload(api, make_wav(tmp_path / "Band - Lied.wav")).json()
    api.post("/api/playlists", json={"name": "Mix"})
    r = api.get("/api/backup")
    assert r.status_code == 200 and "attachment" in r.headers["content-disposition"]
    doc = r.json()
    assert doc["format"] == "chorus-backup" and len(doc["tables"]["songs"]) == 1 and doc["tables"]["playlists"][0]["name"] == "Mix"
    api.delete(f"/api/playlists/{api.get('/api/playlists').json()[0]['id']}")
    assert api.get("/api/playlists").json() == []
    r = api.post("/api/backup/restore", files={"file": ("b.json.gz", gzip.compress(json.dumps(doc).encode()))})
    assert r.status_code == 200 and r.json()["playlists"] == 1 and "lyrics_to_fetch" not in r.json()
    assert [p["name"] for p in api.get("/api/playlists").json()] == ["Mix"]
    assert api.get("/api/songs").json()[0]["id"] == song["id"]
    assert api.post("/api/backup/restore", files={"file": ("x.json", b"nope")}).status_code == 422
