"""What's new and the setup guide: what an account has seen, and the migration that marks the accounts that already exist."""
import sqlalchemy as sa
from alembic import command

from app.core.config import settings
from app.db.migrate import alembic_config

from tests.test_accounts import sign_up


def test_a_new_account_has_seen_nothing_and_remembers_what_it_is_told(api):
    user = sign_up(api, "anna").json()["user"]
    assert (user["whats_new_seen"], user["whats_new_since"], user["setup_done"]) == (None, None, None)
    r = api.patch("/api/auth/me", json={"setup_done": "0.5.0", "whats_new_seen": "0.5.0", "whats_new_since": "0.5.0@2026-12-10T10:00:00Z"})
    assert r.status_code == 200
    me = api.get("/api/auth/me").json()["user"]
    assert (me["setup_done"], me["whats_new_seen"], me["whats_new_since"]) == ("0.5.0", "0.5.0", "0.5.0@2026-12-10T10:00:00Z")
    api.patch("/api/auth/me", json={"whats_new_seen": "0.6.0"})  # only what is sent changes
    assert api.get("/api/auth/me").json()["user"]["setup_done"] == "0.5.0"
    assert api.patch("/api/auth/me", json={"setup_done": "x" * 65}).status_code == 422


def test_0020_marks_the_accounts_that_already_exist(tmp_path, monkeypatch):
    url = f"sqlite:///{(tmp_path / 'old.db').as_posix()}"
    monkeypatch.setattr(settings, "database_url", url)
    config = alembic_config()
    command.upgrade(config, "0019")
    engine = sa.create_engine(url)
    with engine.begin() as c:
        c.execute(sa.text("INSERT INTO users (username, display_name, is_guest, is_admin, created_at) VALUES ('anna','Anna',0,1,'2026-01-01')"))
    command.upgrade(config, "head")
    with engine.connect() as c:
        assert tuple(c.execute(sa.text("SELECT setup_done, whats_new_seen, whats_new_since FROM users WHERE username='anna'")).one()) == ("0.4.0", "0.4.0", None)
    command.downgrade(config, "0019")
    command.upgrade(config, "head")


def test_0020_leaves_a_fresh_install_to_the_guide(tmp_path, monkeypatch):
    url = f"sqlite:///{(tmp_path / 'new.db').as_posix()}"
    monkeypatch.setattr(settings, "database_url", url)
    command.upgrade(alembic_config(), "head")
    with sa.create_engine(url).connect() as c:
        assert tuple(c.execute(sa.text("SELECT setup_done, whats_new_seen FROM users WHERE is_guest = 1")).one()) == (None, None)
