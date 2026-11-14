import itertools
import json
from pathlib import Path

import pytest

from app.services.sync import hlc, merge, model

VECTORS = json.loads((Path(__file__).resolve().parents[2] / "shared" / "sync-vectors.json").read_text())
CASES = VECTORS["cases"]


def full(state: dict) -> dict:
    """A vector's state with the parts it leaves out filled in."""
    return {"format": model.FORMAT, "schema": 1, **state, "records": {**model.empty_records(), **state.get("records", {})}, "tombstones": {**model.empty_tombstones(), **state.get("tombstones", {})}}


def result(state: dict) -> dict:
    return {"records": state["records"], "tombstones": state["tombstones"]}


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_shared_vectors(case):
    local, remotes = full(case["local"]), [full(r) for r in case["remotes"]]
    expected = result(full(case["expected"]))
    merged = merge.merge_states(local, remotes)
    assert result(merged) == expected
    # whichever device is local, in whichever order the others come
    states = [local, *remotes]
    for perm in itertools.permutations(states):
        if not merge.usable(perm[0]):
            continue  # this device's own state is always its own
        assert result(merge.merge_states(perm[0], list(perm[1:]))) == expected
    # merging the result again changes nothing
    assert result(merge.merge_states(merged, remotes)) == expected
    assert result(merge.merge_states(merged, [])) == expected


def test_synced_settings_list_matches_the_vectors():
    assert list(model.SYNCED_SETTINGS) == VECTORS["syncedSettings"]


def test_merge_does_not_change_its_inputs():
    case = next(c for c in CASES if c["name"].startswith("a word:"))
    local, remotes = full(case["local"]), [full(r) for r in case["remotes"]]
    before = json.dumps([local, remotes], sort_keys=True)
    merge.merge_states(local, remotes)
    assert json.dumps([local, remotes], sort_keys=True) == before


# ---------- clock ----------
def test_stamps_are_monotonic_and_compare_as_strings():
    t = [1000.0]
    clock = hlc.HLC("dev1", lambda: t[0])
    a, b = clock.now(), clock.now()  # same millisecond: the counter moves
    assert a < b and a.endswith("-dev1") and b.split("-")[-2] == "0001"
    t[0] = 999.0  # the wall clock went backwards
    c = clock.now()
    assert c > b
    t[0] = 2000.0
    d = clock.now()
    assert d > c and d.split("-")[-2] == "0000"
    assert hlc.parse_stamp(d) == (2_000_000, 0, "dev1")


def test_observe_pushes_the_clock_past_a_remote_stamp():
    clock = hlc.HLC("a", lambda: 1000.0)
    remote = hlc.format_stamp(5_000_000, 3, "b")
    clock.observe(remote)
    assert clock.now() > remote
    clock.observe("garbage")  # ignored


def test_counter_overflow_borrows_the_next_millisecond():
    clock = hlc.HLC("a", lambda: 1.0)
    stamps = [clock.now() for _ in range(hlc.MAX_COUNTER + 3)]
    assert stamps == sorted(stamps) and len(set(stamps)) == len(stamps)


def test_ties_break_by_device_id_and_epoch_is_older_than_everything():
    assert hlc.format_stamp(1000, 0, "a") < hlc.format_stamp(1000, 0, "b") < hlc.format_stamp(1000, 1, "a")
    assert hlc.EPOCH < hlc.format_stamp(0, 0, "a") or hlc.EPOCH <= hlc.format_stamp(0, 0, "")
    with pytest.raises(ValueError):
        hlc.parse_stamp("2026-11-14")
