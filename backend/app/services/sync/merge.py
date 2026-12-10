"""Merging device states (plan §4). Pure: dicts in, a dict out, no database and no clock, so the result depends only on the inputs.

Every rule takes a maximum (of a clock stamp, with the record's own JSON as the last tie-break), so merging is commutative,
associative and idempotent: the order devices sync in does not matter and merging the same state twice changes nothing.
"""
import copy
import json

from app.services.sync.model import REVIEW_FIELDS, SCHEMA, SYNCED_SETTINGS, TOMBSTONE_ENTITIES, empty_records, empty_tombstones, valid_song_key

LWW_KINDS = ("songs", "lyrics", "timing", "playlists", "themes", "settings", "profile")


def _canon(value) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def _newer(a: dict, b: dict) -> bool:
    """Is `a` the record to keep over `b`: the later stamp, equal stamps decided by content so every device picks the same."""
    return (a["updated_at"], _canon(a)) > (b["updated_at"], _canon(b))


def _review_rank(rec: dict) -> tuple:
    review = rec.get("review") or {}
    return (review.get("last_reviewed_at") or "", _canon(review))


def _fold_dictionary(out: dict, key: str, rec: dict) -> None:
    cur = out.get(key)
    if cur is None:
        out[key] = copy.deepcopy(rec)
        return
    content = rec if _newer(rec, cur) else cur
    review = rec if _review_rank(rec) > _review_rank(cur) else cur  # the later review wins whatever happened to the word's text since
    merged = {k: v for k, v in content.items() if k != "review"}
    if "review" in review:
        merged["review"] = review["review"]
    out[key] = copy.deepcopy(merged)


def fold(into: dict, state: dict) -> None:
    """Add one state to `into` ({records, tombstones}): the best record of each key and the latest deletion of each key."""
    records = state.get("records") or {}
    for kind in LWW_KINDS:
        out = into["records"][kind]
        for key, rec in (records.get(kind) or {}).items():
            if kind == "settings" and key not in SYNCED_SETTINGS:
                continue  # a device-only setting in a state file is ignored, whoever wrote it
            if kind in ("songs", "lyrics", "timing") and not valid_song_key(key):
                continue  # not a song key of Chorus (they end up in file names): dropped
            if kind == "playlists" and not all(valid_song_key(k) for k in rec.get("songs") or []):
                rec = {**rec, "songs": [k for k in rec.get("songs") or [] if valid_song_key(k)]}
            if key not in out or _newer(rec, out[key]):
                out[key] = copy.deepcopy(rec)
    for key, rec in (records.get("dictionary") or {}).items():
        _fold_dictionary(into["records"]["dictionary"], key, rec)
    games = into["records"]["games"]
    for key, rec in (records.get("games") or {}).items():  # a finished game never changes: the first copy is as good as any
        if not valid_song_key(rec.get("song_key")):
            continue
        if key not in games or _canon(rec) > _canon(games[key]):
            games[key] = copy.deepcopy(rec)
    tombstones = state.get("tombstones") or {}
    for entity in TOMBSTONE_ENTITIES:
        out = into["tombstones"][entity]
        for key, at in (tombstones.get(entity) or {}).items():
            if (entity == "songs" and not valid_song_key(key)) or len(key) > 255:
                continue
            if key not in out or at > out[key]:
                out[key] = at


def usable(state: dict) -> bool:
    """A state written by a newer version of the app is not read (the person is told to update this device)."""
    return isinstance(state.get("schema"), int) and state["schema"] <= SCHEMA


def merge_states(local: dict, remotes: list[dict]) -> dict:
    """The merged state of this device's own state and the states of the others. The result keeps `local`'s header."""
    into = {"records": empty_records(), "tombstones": empty_tombstones()}
    for state in [local, *[r for r in remotes if usable(r)]]:
        fold(into, state)
    for entity in TOMBSTONE_ENTITIES:  # a record changed after its deletion lives on (and the deletion goes); otherwise the deletion wins
        records = into["records"][entity]
        for key, at in list(into["tombstones"][entity].items()):
            rec = records.get(key)
            if rec is not None and rec["updated_at"] > at:
                del into["tombstones"][entity][key]
            else:
                records.pop(key, None)
    for kind in ("lyrics", "timing"):  # what belongs to a deleted song goes with it
        for key in [k for k in into["records"][kind] if k in into["tombstones"]["songs"]]:
            del into["records"][kind][key]
    out = {k: copy.deepcopy(v) for k, v in local.items() if k not in ("records", "tombstones")}
    out.update(into)
    return out
