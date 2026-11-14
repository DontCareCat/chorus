"""Hybrid logical clock: a stamp is `<ISO UTC ms>-<counter, 4 hex>-<deviceId>`, e.g. `2026-11-14T09:30:00.123Z-0000-a1b2`.

Stamps compare as plain strings (the fixed-width time and counter come first, the device id breaks exact ties the same way everywhere).
A device never issues a stamp that is not greater than every stamp it issued or saw before, so a phone with a slow clock cannot lose
to its own earlier edits, and one with a fast clock only wins until the others' edits catch up with it.
"""
import re
import threading
import time
from collections.abc import Callable
from datetime import datetime, timedelta, timezone

EPOCH = "1970-01-01T00:00:00.000Z-0000-"  # what a record that was never changed here counts as: older than any edit
LEGACY_DELETION = "1970-01-01T00:00:00.001Z-0000-"  # a song hidden before sync existed: later than a never-edited record, earlier than any real edit
_PATTERN = re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)-([0-9a-f]{4})-(.*)$")
MAX_COUNTER = 0xFFFF


def format_stamp(wall_ms: int, counter: int, device_id: str) -> str:
    wall = datetime.fromtimestamp(wall_ms / 1000, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + f"{wall_ms % 1000:03d}Z"
    return f"{wall}-{counter:04x}-{device_id}"


def parse_stamp(stamp: str) -> tuple[int, int, str]:
    """(wall ms, counter, device id); ValueError for anything that is not a stamp."""
    m = _PATTERN.match(stamp)
    if m is None:
        raise ValueError(f"not a clock stamp: {stamp!r}")
    wall = datetime.strptime(m.group(1), "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc)
    return (wall - datetime(1970, 1, 1, tzinfo=timezone.utc)) // timedelta(milliseconds=1), int(m.group(2), 16), m.group(3)


class HLC:
    def __init__(self, device_id: str, clock: Callable[[], float] = time.time):
        self.device_id = device_id
        self._clock = clock
        self._wall = 0
        self._counter = 0
        self._lock = threading.Lock()

    def now(self) -> str:
        with self._lock:
            physical = int(self._clock() * 1000)
            if physical > self._wall:
                self._wall, self._counter = physical, 0
            else:
                self._counter += 1
                if self._counter > MAX_COUNTER:  # 65k stamps inside one millisecond: borrow the next one
                    self._wall, self._counter = self._wall + 1, 0
            return format_stamp(self._wall, self._counter, self.device_id)

    def observe(self, stamp: str) -> None:
        """A stamp from another device was merged: later local stamps must be greater than it."""
        try:
            wall, counter, _ = parse_stamp(stamp)
        except ValueError:
            return
        with self._lock:
            if (wall, counter) > (self._wall, self._counter):
                self._wall, self._counter = wall, counter


_clocks: dict[str, HLC] = {}
_clocks_lock = threading.Lock()


def clock_for(device_id: str) -> HLC:
    """The one clock of this device id in this process."""
    with _clocks_lock:
        if device_id not in _clocks:
            _clocks[device_id] = HLC(device_id)
        return _clocks[device_id]
