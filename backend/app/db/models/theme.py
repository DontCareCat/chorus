from datetime import datetime

from sqlalchemy import ForeignKey, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.database import Base
from app.db.models.types import UTCDateTime, utcnow


class UserTheme(Base):
    """A colour theme a user made or imported. Which theme is in use is each device's own business and is not stored here."""

    __tablename__ = "user_themes"
    __table_args__ = (UniqueConstraint("user_id", "uuid", name="uq_user_theme_uuid"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    uuid: Mapped[str] = mapped_column(String(36))  # the theme's id on every device (row ids never travel)
    name: Mapped[str] = mapped_column(String(40))
    base: Mapped[str] = mapped_column(String(5))
    data: Mapped[str] = mapped_column(Text)  # JSON {colors, effects}
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    sync_updated_at: Mapped[str | None] = mapped_column(String(64), default=None)
