from sqlalchemy import String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.database import Base


class AppSetting(Base):
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[str] = mapped_column(Text)  # JSON
    sync_updated_at: Mapped[str | None] = mapped_column(String(64), default=None)  # hybrid logical clock of the last local change that syncs (services/sync/hlc.py); None = never changed here
