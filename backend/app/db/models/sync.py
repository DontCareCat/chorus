from datetime import datetime

from sqlalchemy import Boolean, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.database import Base
from app.db.models.types import UTCDateTime


class SyncTombstone(Base):
    """A record that was deleted here (or on another device): kept so the deletion travels. user_id is None for the shared library (songs)."""

    __tablename__ = "sync_tombstones"
    __table_args__ = (UniqueConstraint("entity", "sync_key", "user_id", name="uq_sync_tombstone"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True, default=None)
    entity: Mapped[str] = mapped_column(String(32))  # songs | dictionary | playlists
    sync_key: Mapped[str] = mapped_column(String(255).with_variant(String(255, collation="utf8mb4_bin"), "mysql"))  # binary on MySQL: schon and schön are different keys
    deleted_at: Mapped[str] = mapped_column(String(64))  # hybrid logical clock


class SyncState(Base):
    """One Chorus account's cloud sync: which Google account, what is switched on, how far the last round got."""

    __tablename__ = "sync_state"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    device_id: Mapped[str] = mapped_column(String(64))
    device_name: Mapped[str] = mapped_column(String(100), default="", server_default="")
    google_email: Mapped[str | None] = mapped_column(String(255), default=None)
    refresh_token_enc: Mapped[str | None] = mapped_column(Text, default=None)  # encrypted; never leaves the server
    enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    audio_enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    backups_enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    backups_keep: Mapped[int] = mapped_column(Integer, default=10, server_default="10")
    last_pull: Mapped[str | None] = mapped_column(Text, default=None)  # JSON: per device file, the modifiedTime merged last
    last_push_hash: Mapped[str | None] = mapped_column(String(64), default=None)
    last_sync_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)
    last_error: Mapped[str | None] = mapped_column(Text, default=None)  # JSON {kind, message, since}
    audio_cellular: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")  # may audio use mobile data (a phone's setting; kept here for completeness)
    oauth_kind: Mapped[str] = mapped_column(String(8), default="device", server_default="device")  # which Google client issued the refresh token: device | web
    legacy_stamped: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")  # the data from before sync got its first stamps
    audio_upload: Mapped[str | None] = mapped_column(Text, default=None)  # JSON {sha, size, url}: the upload that was interrupted
    audio_error: Mapped[str | None] = mapped_column(String(16), default=None)  # quota
    data_key_enc: Mapped[str | None] = mapped_column(Text, default=None)  # the unwrapped data key, encrypted like the refresh token
    key_id: Mapped[str | None] = mapped_column(String(16), default=None)
    key_info: Mapped[str | None] = mapped_column(Text, default=None)  # JSON {device, at}
    key_state: Mapped[str] = mapped_column(String(8), default="check", server_default="check")  # check | set | enter | ready
    last_backup_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)
    last_backup_hash: Mapped[str | None] = mapped_column(String(64), default=None)
