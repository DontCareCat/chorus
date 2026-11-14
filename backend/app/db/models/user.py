from datetime import datetime

from sqlalchemy import Boolean, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.database import Base
from app.db.models.types import UTCDateTime, utcnow

GUEST_USERNAME = "guest"


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(64), unique=True)  # stored lower-case
    display_name: Mapped[str] = mapped_column(String(64))
    password_hash: Mapped[str | None] = mapped_column(String(255), default=None)  # None for the guest
    is_guest: Mapped[bool] = mapped_column(Boolean, default=False)
    is_admin: Mapped[bool] = mapped_column(Boolean, default=False)
    daily_card_limit: Mapped[int] = mapped_column(Integer, default=0, server_default="0")  # dictionary cards reviewed per day; 0 = no limit
    translation_language: Mapped[str] = mapped_column(String(16), default="en", server_default="en")  # what the dictionary translates into
    dictionary_mode: Mapped[str] = mapped_column(String(8), default="auto", server_default="auto")  # auto: answered words are added; manual: only the words the user picks
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    sync_updated_at: Mapped[str | None] = mapped_column(String(64), default=None)  # hybrid logical clock of the last local change that syncs (services/sync/hlc.py); None = never changed here


class UserSession(Base):
    __tablename__ = "user_sessions"

    id: Mapped[int] = mapped_column(primary_key=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)  # SHA-256 of the cookie value
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)
