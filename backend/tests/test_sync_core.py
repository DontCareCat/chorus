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


# ---------- encryption (shared/sync-crypto-vectors.json) ----------
import gzip as _gzip
import unicodedata

from app.services.sync import crypto

CRYPTO = json.loads((Path(__file__).resolve().parents[2] / "shared" / "sync-crypto-vectors.json").read_text())


def test_key_file_vector_is_reproduced_and_opens_with_the_password():
    v = CRYPTO["keyFile"]
    doc, key = crypto.new_key(v["password"], data_key=bytes.fromhex(v["dataKeyHex"]), key_id=v["keyId"], salt=bytes.fromhex(v["saltHex"]), nonce=bytes.fromhex(v["nonceHex"]), n=v["n"])
    assert doc == v["expected"] and key.hex() == v["dataKeyHex"]
    assert crypto.unwrap(v["expected"], v["password"]).hex() == v["dataKeyHex"]
    with pytest.raises(crypto.WrongPassword):
        crypto.unwrap(v["expected"], v["password"] + "x")


def test_passwords_are_normalised_so_the_same_text_always_opens():
    v = CRYPTO["passwordNfc"]
    assert unicodedata.normalize("NFC", v["decomposed"]) == v["password"] and v["decomposed"] != v["password"]
    assert crypto.unwrap(v["expected"], v["decomposed"]) == crypto.unwrap(v["expected"], v["password"])


def test_file_vector_is_reproduced_and_decrypts_back():
    v = CRYPTO["file"]
    key = bytes.fromhex(v["dataKeyHex"])
    blob = crypto.encrypt(key, v["keyId"], bytes.fromhex(v["plainHex"]), nonce=bytes.fromhex(v["nonceHex"]))
    assert blob.hex() == v["expectedHex"] and blob[:4] == b"CHSY" and blob[4] == 1 and blob[5:13].hex() == v["keyId"]
    assert crypto.decrypt(key, v["keyId"], blob).hex() == v["plainHex"]
    assert json.loads(_gzip.decompress(crypto.decrypt(key, v["keyId"], blob))) == {"hello": "wor\u00f6ld"}


def test_encrypted_files_refuse_tampering_other_keys_and_junk():
    key, kid = bytes(range(32)), "0011223344556677"
    blob = crypto.encrypt(key, kid, b"hello")
    assert crypto.decrypt(key, kid, blob) == b"hello" and blob != crypto.encrypt(key, kid, b"hello")  # a new nonce every time
    with pytest.raises(crypto.OtherKey) as e:
        crypto.decrypt(key, "ffffffffffffffff", blob)
    assert e.value.key_id == kid
    tampered = blob[:-1] + bytes([blob[-1] ^ 1])
    with pytest.raises(crypto.BadFile):
        crypto.decrypt(key, kid, tampered)
    header_changed = blob[:4] + bytes([1]) + bytes.fromhex("0011223344556678") + blob[13:]
    with pytest.raises(crypto.OtherKey):
        crypto.decrypt(key, kid, header_changed)
    for junk in (b"", b"CHSY", b"x" * 80):
        with pytest.raises(crypto.BadFile):
            crypto.key_id_of(junk)
    newer = blob[:4] + bytes([2]) + blob[5:]
    with pytest.raises(crypto.BadFile):
        crypto.key_id_of(newer)


def test_the_default_cost_is_2_to_the_17th_and_old_2_to_the_15th_files_still_open():
    assert crypto.SCRYPT_N == 2**17
    doc, key = crypto.new_key("old password", n=2**15)  # a file written before the default was raised
    assert doc["kdf"]["n"] == 2**15 and crypto.unwrap(doc, "old password") == key
    new_doc, new_key = crypto.new_key("new password")
    assert new_doc["kdf"]["n"] == 2**17 and crypto.unwrap(new_doc, "new password") == new_key


@pytest.mark.parametrize("kdf", [{"n": 2**30}, {"n": 3 * 2**10}, {"n": 2**17, "r": 1000}, {"n": 2**17, "p": 1000}, {"n": 2**20, "r": 16}, {"n": 1}, {"n": 2**15, "r": 0}])
def test_a_key_file_cannot_ask_for_unreasonable_work(kdf):
    doc, _ = crypto.new_key("password 123", n=1024)
    doc["kdf"] = {**doc["kdf"], **kdf}
    with pytest.raises(crypto.BadFile):  # refused before any work is done (a huge scrypt would take the server down)
        crypto.unwrap(doc, "password 123")
