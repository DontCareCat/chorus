import os
from collections.abc import Iterator

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.db import models  # noqa: F401
from app.db.database import Base

# In-memory SQLite by default; set TEST_DATABASE_URL to run the suite against MySQL.
TEST_URL = os.environ.get("TEST_DATABASE_URL", "sqlite://")


@pytest.fixture
def session() -> Iterator[Session]:
    if TEST_URL.startswith("sqlite"):
        engine = create_engine(TEST_URL, poolclass=StaticPool, connect_args={"check_same_thread": False})
        event.listen(engine, "connect", lambda c, _: c.execute("PRAGMA foreign_keys=ON"))
    else:
        engine = create_engine(TEST_URL)
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    with sessionmaker(bind=engine, expire_on_commit=False)() as s:
        yield s
    Base.metadata.drop_all(engine)
    engine.dispose()  # a MySQL server runs out of connections otherwise


# ---------- API-level fixtures ----------
import json
import wave
from pathlib import Path

import httpx
from fastapi.testclient import TestClient

from app.api.deps import get_cover_client, get_lrclib_client, get_session_factory, get_translator, get_wiktionary
from app.core.config import settings as env
from app.db.database import get_session
from app.main import app
from app.services.dictionary.lookup import Translator, Wiktionary
from app.services.library.covers import CoverClient
from app.services.lyrics.lrclib import LrclibClient


def make_wav(path: Path, seconds: float = 2.0, seed: int = 0) -> Path:
    """Tiny valid WAV; `seed` makes the bytes (hence the hash) unique."""
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(8000)
        w.writeframes(b"".join((seed + i % 7).to_bytes(2, "little") for i in range(int(8000 * seconds))))
    return path


def lrclib_json(id=1, artist="Rammstein", title="Du hast", duration=2.0, synced="[00:00.50] Du hast\n[00:01.20] mich gefragt",
                plain="Du hast\nmich gefragt", instrumental=False):
    return {"id": id, "artistName": artist, "trackName": title, "albumName": "A", "duration": duration,
            "instrumental": instrumental, "syncedLyrics": synced, "plainLyrics": plain}


class FakeLrclib:
    """Controllable LRCLIB server behind httpx.MockTransport."""

    def __init__(self):
        self.get_result: dict | None = None
        self.search_result: list[dict] = []
        self.by_id: dict[int, dict] = {}
        self.status: int | None = None  # force an HTTP status
        self.calls: list[str] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request.url.path)
        if self.status:
            return httpx.Response(self.status)
        path = request.url.path
        if path.endswith("/search"):
            return httpx.Response(200, json=self.search_result)
        if "/get/" in path:
            j = self.by_id.get(int(path.rsplit("/", 1)[1]))
            return httpx.Response(200, json=j) if j else httpx.Response(404)
        return httpx.Response(200, json=self.get_result) if self.get_result else httpx.Response(404)

    def client(self) -> LrclibClient:
        http = httpx.Client(transport=httpx.MockTransport(self.handler), base_url="https://lrclib.test/api")
        return LrclibClient(http, retries=3, backoff=0, sleep=lambda _: None)


PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64  # enough to be recognised as an image


class FakeCovers:
    """MusicBrainz + Cover Art Archive behind httpx.MockTransport. Default: nothing found, no network."""

    def __init__(self):
        self.releases: list[dict] = []  # /release results
        self.recordings: list[dict] = []  # /recording results
        self.images: dict[str, bytes] = {}  # mbid -> image bytes (missing = 404)
        self.status: int | None = None  # force an HTTP status on MusicBrainz
        self.calls: list[str] = []
        self.sleeps: list[float] = []

    def mb_handler(self, request: httpx.Request) -> httpx.Response:
        self.calls.append("mb:" + request.url.path)
        if self.status:
            return httpx.Response(self.status)
        if request.url.path.endswith("/release"):
            return httpx.Response(200, json={"releases": self.releases})
        return httpx.Response(200, json={"recordings": self.recordings})

    def caa_handler(self, request: httpx.Request) -> httpx.Response:
        self.calls.append("caa:" + request.url.path)
        mbid = request.url.path.split("/")[2]
        data = self.images.get(mbid)
        return httpx.Response(200, content=data) if data is not None else httpx.Response(404)

    def client(self) -> CoverClient:
        mb = httpx.Client(transport=httpx.MockTransport(self.mb_handler), base_url="https://mb.test/ws/2")
        caa = httpx.Client(transport=httpx.MockTransport(self.caa_handler), base_url="https://caa.test")
        return CoverClient(mb, caa, retries=3, backoff=0, sleep=self.sleeps.append, min_gap=0)


class FakeDictionary:
    """MyMemory-style translation service + Wiktionary behind httpx.MockTransport. Default: every text is 'translated'
    to "<text> [de>en]", no Wiktionary page exists, no network."""

    def __init__(self):
        self.translations: dict[str, str] = {}  # text -> translation
        self.pages: dict[str, str] = {}  # Wiktionary title -> wikitext
        self.status: int | None = None  # force an HTTP status on the translation service
        self.quota = False  # answer like MyMemory does when the daily quota is used up
        self.wikt_status: int | None = None
        self.calls: list[str] = []
        self.sleeps: list[float] = []

    def tr_handler(self, request: httpx.Request) -> httpx.Response:
        text, pair = request.url.params["q"], request.url.params["langpair"]
        self.calls.append(f"tr:{pair}:{text}")
        if self.status:
            return httpx.Response(self.status)
        if self.quota:
            return httpx.Response(200, json={"responseData": {"translatedText": "MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY"}, "responseStatus": 429})
        src, dst = pair.split("|")
        return httpx.Response(200, json={"responseData": {"translatedText": self.translations.get(text, f"{text} [{src}>{dst}]")}, "responseStatus": 200})

    def wk_handler(self, request: httpx.Request) -> httpx.Response:
        title = request.url.params["page"]
        self.calls.append(f"wk:{title}")
        if self.wikt_status:
            return httpx.Response(self.wikt_status)
        if title in self.pages:
            return httpx.Response(200, json={"parse": {"title": title, "wikitext": self.pages[title]}})
        return httpx.Response(200, json={"error": {"code": "missingtitle"}})

    def translator(self) -> Translator:
        http = httpx.Client(transport=httpx.MockTransport(self.tr_handler), base_url="https://tr.test")
        return Translator(http, retries=3, backoff=0, sleep=self.sleeps.append, min_gap=0)

    def wiktionary(self) -> Wiktionary:
        http = httpx.Client(transport=httpx.MockTransport(self.wk_handler), base_url="https://wk.test")
        return Wiktionary(http, retries=3, backoff=0, sleep=self.sleeps.append, min_gap=0)


def release(mbid, title="Album", artist="Rammstein", score=100, date="2001-01-01"):
    return {"id": mbid, "title": title, "score": score, "date": date, "artist-credit": [{"name": artist, "joinphrase": ""}]}


@pytest.fixture
def covers() -> FakeCovers:
    return FakeCovers()


@pytest.fixture
def dictionary() -> FakeDictionary:
    return FakeDictionary()


@pytest.fixture
def lrclib() -> FakeLrclib:
    return FakeLrclib()


@pytest.fixture
def api(session, lrclib, covers, dictionary, tmp_path, monkeypatch) -> Iterator[TestClient]:
    monkeypatch.setattr(env, "media_dir", str(tmp_path / "media"))
    monkeypatch.setattr(env, "library_dirs", "")
    monkeypatch.setattr(env, "covers_dir", str(tmp_path / "covers"))
    factory = sessionmaker(bind=session.get_bind(), expire_on_commit=False)
    client = lrclib.client()
    def _get_session():
        with factory() as s:
            yield s

    app.dependency_overrides[get_session] = _get_session
    app.dependency_overrides[get_session_factory] = lambda: factory
    app.dependency_overrides[get_lrclib_client] = lambda: client
    cover_client = covers.client()
    app.dependency_overrides[get_cover_client] = lambda: cover_client
    translator, wiktionary = dictionary.translator(), dictionary.wiktionary()
    app.dependency_overrides[get_translator] = lambda: translator
    app.dependency_overrides[get_wiktionary] = lambda: wiktionary
    with TestClient(app, client=("127.0.0.1", 50000)) as c:  # this machine: path imports are allowed
        yield c
    app.dependency_overrides.clear()



@pytest.fixture(autouse=True)
def _fresh_login_throttle():
    from app.services.accounts import auth

    auth.throttle.reset()
    yield
    auth.throttle.reset()


@pytest.fixture(autouse=True)
def _no_background_sync(monkeypatch):
    """Cloud sync is off unless a test turns it on (no Google client id, no runner thread), and no sign-in is left over from another test."""
    from app.api.routes import sync as sync_routes

    monkeypatch.setattr(env, "google_client_id", "")
    monkeypatch.setattr(env, "google_client_secret", "")
    monkeypatch.setattr(env, "sync_runner", False)
    sync_routes._flows.clear()
