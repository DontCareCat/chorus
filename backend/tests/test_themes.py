import json

import pytest

from app.db.models import SyncTombstone, UserTheme
from app.services.sync import backup
from tests.test_accounts import other_browser, sign_up
from tests.test_sync_roundtrip import Device, devs  # noqa: F401 (fixture)

THEME = {
    "name": "Evening", "base": "dark",
    "colors": {"bg": "#101010", "surface": "#181818", "text": "#eeeeee", "fill": "#f3e749", "accent": "#f0d947", "correct": "#63d18f", "almost": "#ffa659", "wrong": "#f97770", "line": None},
    "effects": {"border": "rgb", "background": "stars", "speed": "lively", "on": ["cards"]},
}


def make(api, **changes):
    r = api.post("/api/themes", json={**THEME, **changes})
    assert r.status_code == 201, r.text
    return r.json()


def test_create_list_update_delete(api):
    t = make(api, name="  Evening ")
    assert t["name"] == "Evening" and t["colors"]["bg"] == "#101010" and t["effects"]["on"] == ["cards"]
    assert api.get("/api/themes").json() == [t]
    changed = api.patch(f"/api/themes/{t['id']}", json={**THEME, "name": "Night"}).json()
    assert changed["name"] == "Night" and changed["id"] == t["id"]
    assert api.delete(f"/api/themes/{t['id']}").status_code == 204
    assert api.get("/api/themes").json() == []
    assert api.delete(f"/api/themes/{t['id']}").status_code == 404


@pytest.mark.parametrize("bad", [
    {"name": "   "}, {"name": "x" * 41}, {"base": "blue"},
    {"colors": {**THEME["colors"], "bg": "red"}}, {"colors": {**THEME["colors"], "bg": "#101010;}body{display:none"}},
    {"effects": {**THEME["effects"], "border": "fire"}},
])
def test_bad_values_are_refused(api, bad):
    assert api.post("/api/themes", json={**THEME, **bad}).status_code == 422


def test_at_most_fifty_and_nobody_sees_another_accounts(api):
    t = make(api)
    for _ in range(49):
        make(api)
    assert api.post("/api/themes", json=THEME).status_code == 409
    other = other_browser(api)
    sign_up(other, "mia")
    assert other.get("/api/themes").json() == []
    assert other.patch(f"/api/themes/{t['id']}", json=THEME).status_code == 404


def add(d: Device, uuid="11111111-2222-3333-4444-555555555555", name="Evening") -> UserTheme:
    row = UserTheme(user_id=d.user.id, uuid=uuid, name=name, base="dark", data=json.dumps({"colors": THEME["colors"], "effects": THEME["effects"]}))
    d.session.add(row)
    d.session.commit()
    return row


def themes(d: Device) -> dict:
    return {t.uuid: t.name for t in d.session.query(UserTheme).all()}


def test_a_theme_travels_is_renamed_and_deleted(devs):  # noqa: F811
    a, b = devs
    row = add(a)
    assert row.sync_updated_at
    b.sync_from(a)
    assert themes(b) == {row.uuid: "Evening"} and a.state()["records"]["themes"] == b.state()["records"]["themes"]
    mine = b.session.query(UserTheme).one()
    mine.name = "Night"
    b.session.commit()
    a.sync_from(b)
    assert themes(a) == {row.uuid: "Night"}
    a.session.delete(a.session.query(UserTheme).one())
    a.session.commit()
    assert a.session.query(SyncTombstone).filter_by(entity="themes").count() == 1
    b.sync_from(a)
    assert themes(b) == {}
    a.sync_from(b)
    assert themes(a) == {}


def test_restore_brings_themes_back_and_an_old_backup_leaves_them(devs, tmp_path, monkeypatch):  # noqa: F811
    a, _ = devs
    monkeypatch.setattr(backup, "backups_dir", lambda: tmp_path)
    add(a)
    doc = backup.export_backup(a.session, a.user)
    assert [t["name"] for t in doc["tables"]["user_themes"]] == ["Evening"]
    add(a, uuid="99999999-2222-3333-4444-555555555555", name="Later")
    old = {**doc, "schema": 18, "tables": {k: v for k, v in doc["tables"].items() if k != "user_themes"}}
    backup.restore_backup(a.session, a.user, old)
    assert sorted(themes(a).values()) == ["Evening", "Later"]
    backup.restore_backup(a.session, a.user, doc)
    assert list(themes(a).values()) == ["Evening"]
