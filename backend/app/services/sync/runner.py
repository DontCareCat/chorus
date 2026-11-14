"""The background side of sync: one thread, a list of accounts that are due. A round runs for an account at app start, 30 s after the last local
change (debounced), every 15 min, and when "Sync now" is pressed. Nothing waits for the network except this thread."""
import logging
import threading
import time
from collections.abc import Callable

import httpx
from sqlalchemy.orm import Session, sessionmaker

from app.db.models import SyncState, User
from app.db.models.types import utcnow
from app.services.lyrics.lrclib import LrclibClient
from app.services.sync import audio, cloud, track
from app.services.sync.google import AuthError, GoogleError
from app.services.sync.lyrics_fetch import fill_lyrics

log = logging.getLogger(__name__)

DEBOUNCE = 30.0
INTERVAL = 15 * 60.0
RETRY_FIRST, RETRY_MAX = 30.0, 15 * 60.0  # after a failed round: 30 s, doubling to 15 min


class SyncRunner:
    def __init__(
        self, factory: sessionmaker, http: Callable[[], httpx.Client] | httpx.Client | None = None, lrclib: Callable[[Session], LrclibClient] | None = None,
        clock: Callable[[], float] = time.monotonic, debounce: float = DEBOUNCE, interval: float = INTERVAL, drive_options: dict | None = None,
    ):
        self.factory, self._http, self._lrclib = factory, http, lrclib
        self.clock, self.debounce, self.interval, self.drive_options = clock, debounce, interval, drive_options or {}
        self.due: dict[int, float] = {}
        self.running: set[int] = set()
        self.audio_pending: set[int] = set()  # accounts whose audio pass is still to run (it runs after the rounds that are due, and gives way to them)
        self.progress: dict[int, audio.Progress] = {}  # the audio transfer under way, by account
        self.failures: dict[int, int] = {}
        self._enabled_cache: set[int] = set()
        self._lock = threading.Lock()
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    # ----- scheduling
    def trigger(self, user_id: int, delay: float = 0.0) -> None:
        with self._lock:
            self.due[user_id] = self.clock() + delay
        self._wake.set()

    def notify_change(self) -> None:
        """Something that syncs changed: every connected account gets a round in `debounce` seconds (each change moves it back again)."""
        with self._lock:
            for uid in list(self._enabled_cache):
                self.due[uid] = self.clock() + self.debounce

    def refresh_enabled(self) -> None:
        with self.factory() as s:
            self._enabled_cache = {r.user_id for r in s.query(SyncState).filter(SyncState.enabled.is_(True), SyncState.refresh_token_enc.is_not(None))}

    def start_all(self) -> None:
        """App start: a round for everyone who is connected."""
        self.refresh_enabled()
        for uid in self._enabled_cache:
            self.trigger(uid)

    def tick(self) -> list[int]:
        now = self.clock()
        with self._lock:
            ready = [uid for uid, at in self.due.items() if at <= now and uid not in self.running]
        for uid in ready:
            self.run_user(uid)
        for uid in sorted(self.audio_pending):  # audio goes last, and stops (to come back) when a round is due
            if self._round_waiting():
                break
            self.run_audio(uid)
        return ready

    def _round_waiting(self) -> bool:
        with self._lock:
            return any(at <= self.clock() and uid not in self.running for uid, at in self.due.items())

    def run_audio(self, user_id: int) -> None:
        """One audio pass for an account: files up and down, between the rounds. It stops after the piece in flight when a round (Sync now, the 30 s after a
        change, the 15 minutes, another account's) is due, and is picked up again after that round."""
        self.audio_pending.discard(user_id)
        try:
            with self.factory() as session:
                user = session.get(User, user_id)
                st = session.get(SyncState, user_id) if user else None
                if st is None or not st.enabled or not st.audio_enabled or not cloud.connected(st) or st.key_state != "ready":
                    return
                drive = cloud.make_drive(st, self._client(), **self.drive_options)
                try:
                    res = audio.sync_audio(session, user, drive, lambda p: self._progress(user_id, p), lambda: self._stop.is_set() or self._round_waiting())
                    if res.interrupted and st.audio_enabled and not self._stop.is_set():
                        self.audio_pending.add(user_id)
                except GoogleError as e:
                    session.rollback()
                    st = session.get(SyncState, user_id)
                    cloud.set_error(st, e)
                    session.commit()
                    self.trigger(user_id, self._retry(user_id))  # a round (which brings the audio pass again) after the pause
        except Exception:
            log.exception("audio pass failed")

    def is_running(self, user_id: int) -> bool:
        return user_id in self.running

    # ----- one account
    def _client(self) -> httpx.Client | None:
        return self._http() if callable(self._http) else self._http

    def run_user(self, user_id: int) -> None:
        with self._lock:
            self.due.pop(user_id, None)
            self.running.add(user_id)
        delay: float | None = self.interval
        try:
            with self.factory() as session:
                user = session.get(User, user_id)
                st = session.get(SyncState, user_id) if user else None
                if st is None or not st.enabled or not cloud.connected(st):
                    delay = None
                    return
                delay = self._round(session, user, st)
        except Exception:  # a round must never take the thread down
            log.exception("sync round failed")
            delay = self._retry(user_id)
        finally:
            with self._lock:
                self.running.discard(user_id)
                if delay is not None:
                    self.due.setdefault(user_id, self.clock() + delay)

    def _progress(self, user_id: int, p: "audio.Progress | None") -> None:
        if p is None:
            self.progress.pop(user_id, None)
        else:
            self.progress[user_id] = audio.Progress(**p.__dict__)  # a copy: the status is read from another thread

    def _retry(self, user_id: int) -> float:
        n = self.failures[user_id] = self.failures.get(user_id, 0) + 1
        return min(RETRY_FIRST * 2 ** (n - 1), RETRY_MAX)

    def _round(self, session: Session, user: User, st: SyncState) -> float | None:
        def lyrics(s: Session, ids: list[int]) -> int:
            if self._lrclib is None:
                from app.api.deps import get_lrclib_client

                return fill_lyrics(s, get_lrclib_client(s), ids)
            return fill_lyrics(s, self._lrclib(s), ids)

        try:
            drive = cloud.make_drive(st, self._client(), **self.drive_options)
            cloud.run_round(session, user, drive, lyrics)
            if cloud.auto_backup_due(session, user):
                cloud.create_backup(session, user, drive, auto=True)
            if st.key_state == "ready" and st.audio_enabled:
                self.audio_pending.add(user.id)  # (the transfers are a step of their own, so that they cannot hold up a round)
            self.failures.pop(user.id, None)
            return self.interval
        except AuthError as e:
            session.rollback()
            cloud.set_error(st, e)
            session.commit()
            self.failures.pop(user.id, None)
            return None  # nothing to retry until the person signs in again
        except GoogleError as e:
            session.rollback()
            st = session.get(SyncState, user.id)
            cloud.set_error(st, e)
            session.commit()
            return self._retry(user.id)

    # ----- the thread
    def start(self) -> None:
        if self._thread is not None:
            return
        self.start_all()
        self._thread = threading.Thread(target=self._loop, name="chorus-sync", daemon=True)
        self._thread.start()

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.tick()
            except Exception:
                log.exception("sync scheduler")
            self._wake.wait(1.0)
            self._wake.clear()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        if self._thread is not None:
            self._thread.join(timeout=5)
        self._thread = None

    @property
    def alive(self) -> bool:
        return self._thread is not None and self._thread.is_alive()
