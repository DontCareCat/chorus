"""cloud sync: change stamps, tombstones and the per-account sync state

Revision ID: 0018
Revises: 0017

sync_updated_at (the hybrid logical clock of the last local change, see app/services/sync/hlc.py) on songs, lyrics, dictionary entries, playlists,
app settings and users; songs.sync_timing_at for the timing edit. NULL = never changed here, which counts as older than any edit.
sync_tombstones: what was deleted, so the deletion travels. sync_state: one row per account that connected a Google Drive.
"""
import sqlalchemy as sa
from alembic import op

from app.db.models.types import UTCDateTime

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None

STAMPED = ("songs", "lyrics", "dictionary_entries", "playlists", "app_settings", "users")


def upgrade() -> None:
    for table in STAMPED:
        with op.batch_alter_table(table) as batch:
            batch.add_column(sa.Column("sync_updated_at", sa.String(64), nullable=True))
    with op.batch_alter_table("songs") as batch:
        batch.add_column(sa.Column("sync_timing_at", sa.String(64), nullable=True))
    op.create_table(
        "sync_tombstones",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=True),
        sa.Column("entity", sa.String(32), nullable=False),
        sa.Column("sync_key", sa.String(255).with_variant(sa.String(255, collation="utf8mb4_bin"), "mysql"), nullable=False),  # binary: schon and schön are different keys
        sa.Column("deleted_at", sa.String(64), nullable=False),
        sa.UniqueConstraint("entity", "sync_key", "user_id", name="uq_sync_tombstone"),
    )
    op.create_index("ix_sync_tombstones_user_id", "sync_tombstones", ["user_id"])
    op.create_table(
        "sync_state",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("device_id", sa.String(64), nullable=False),
        sa.Column("device_name", sa.String(100), nullable=False, server_default=""),
        sa.Column("google_email", sa.String(255), nullable=True),
        sa.Column("refresh_token_enc", sa.Text(), nullable=True),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default="0"),
        sa.Column("audio_enabled", sa.Boolean(), nullable=False, server_default="0"),
        sa.Column("backups_enabled", sa.Boolean(), nullable=False, server_default="0"),
        sa.Column("backups_keep", sa.Integer(), nullable=False, server_default="10"),
        sa.Column("last_pull", sa.Text(), nullable=True),
        sa.Column("last_push_hash", sa.String(64), nullable=True),
        sa.Column("last_sync_at", UTCDateTime(), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),  # JSON {kind, message, since}
        sa.Column("audio_cellular", sa.Boolean(), nullable=False, server_default="0"),
        sa.Column("oauth_kind", sa.String(8), nullable=False, server_default="device"),  # which Google client issued the refresh token: device | web (a token only refreshes with its own client)
        sa.Column("legacy_stamped", sa.Boolean(), nullable=False, server_default="0"),  # the data from before sync got its first stamps
        sa.Column("audio_upload", sa.Text(), nullable=True),  # JSON {sha, size, url}: the upload that was interrupted, to go on with
        sa.Column("audio_error", sa.String(16), nullable=True),  # quota: Drive is full, uploads stopped
        sa.Column("data_key_enc", sa.Text(), nullable=True),  # the unwrapped data key, encrypted like the refresh token (see services/sync/crypto.py)
        sa.Column("key_id", sa.String(16), nullable=True),
        sa.Column("key_info", sa.Text(), nullable=True),  # JSON {device, at}: who made the sync password and when (shown when another device is asked for it)
        sa.Column("key_state", sa.String(8), nullable=False, server_default="check"),  # check | set (first device: choose a password) | enter (join: type it) | ready
        sa.Column("last_backup_at", UTCDateTime(), nullable=True),
        sa.Column("last_backup_hash", sa.String(64), nullable=True),
    )


    if op.get_bind().dialect.name == "mysql":  # the word is a casefolded key: utf8mb4_unicode_ci would call schon and schön the same word and break the unique key
        op.execute("ALTER TABLE dictionary_entries MODIFY word VARCHAR(100) COLLATE utf8mb4_bin NOT NULL")


def downgrade() -> None:
    op.drop_table("sync_state")
    op.drop_table("sync_tombstones")
    with op.batch_alter_table("songs") as batch:
        batch.drop_column("sync_timing_at")
    for table in reversed(STAMPED):
        with op.batch_alter_table(table) as batch:
            batch.drop_column("sync_updated_at")
