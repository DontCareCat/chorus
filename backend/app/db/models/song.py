import enum
from datetime import datetime

from sqlalchemy import Integer, Boolean, Enum, Float, String, Text
from sqlalchemy import false as sa_false
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.database import Base
from app.db.models.types import UTCDateTime, utcnow


class SongSource(str, enum.Enum):
    library = "library"  # discovered folder, used in place
    import_ = "import"  # copied from a server path into MEDIA_DIR
    upload = "upload"  # uploaded from the browser
    youtube = "youtube"  # played by the YouTube player; no file
    cloud = "cloud"  # known from another device through sync; no audio file here yet (unavailable until it arrives)


class LyricsStatus(str, enum.Enum):
    pending = "pending"
    found = "found"
    needs_choice = "needs_choice"
    not_found = "not_found"


class Song(Base):
    __tablename__ = "songs"

    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(300))
    artist: Mapped[str] = mapped_column(String(300), default="")
    album: Mapped[str | None] = mapped_column(String(300), default=None)
    duration: Mapped[float] = mapped_column(Float)
    language_source: Mapped[str] = mapped_column(String(16), default="default", server_default="default")  # default | detected | manual
    cover_source: Mapped[str | None] = mapped_column(String(16), default=None)  # embedded | online | none; None = not looked at yet
    cover_file: Mapped[str | None] = mapped_column(String(100), default=None)  # file name in the covers folder (online covers)
    sample_rate: Mapped[int | None] = mapped_column(Integer, default=None)  # Hz; the player matches its audio context to it
    language: Mapped[str] = mapped_column(String(16))  # language of the lyrics = language being learned
    lyrics_offset: Mapped[float] = mapped_column(Float, default=0.0)  # user timing correction, seconds
    lyrics_times_edited: Mapped[str | None] = mapped_column(Text, default=None)  # JSON: one start time per line of the active lyrics, set in the timing editor (None = not edited)
    lyrics_times_edited_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)
    source: Mapped[SongSource] = mapped_column(Enum(SongSource, native_enum=False, length=16))
    file_path: Mapped[str | None] = mapped_column(String(1000), default=None)  # None for YouTube songs
    file_name: Mapped[str | None] = mapped_column(String(300), default=None)
    youtube_id: Mapped[str | None] = mapped_column(String(16), unique=True, default=None)
    youtube_channel: Mapped[str | None] = mapped_column(String(300), default=None)
    youtube_checked_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)  # the channel and playability are checked again, and the length dropped, after 30 days (title and artist are the user's own)
    available: Mapped[bool] = mapped_column(Boolean, default=True)
    removed: Mapped[bool] = mapped_column(Boolean, default=False, server_default=sa_false())  # hidden library song
    has_cover: Mapped[bool | None] = mapped_column(Boolean, default=None)  # None = not checked yet
    lyrics_status: Mapped[LyricsStatus] = mapped_column(
        Enum(LyricsStatus, native_enum=False, length=16), default=LyricsStatus.pending
    )
    content_hash: Mapped[str] = mapped_column(String(64), unique=True)  # SHA-256 of the audio file
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    sync_updated_at: Mapped[str | None] = mapped_column(String(64), default=None)  # hybrid logical clock of the last local change that syncs (services/sync/hlc.py); None = never changed here
    sync_timing_at: Mapped[str | None] = mapped_column(String(64), default=None)  # the same clock for the timing edit (lyrics_times_edited), which syncs on its own

    lyrics: Mapped[list["Lyrics"]] = relationship(back_populates="song")  # noqa: F821

    @property
    def timing_edited(self) -> bool:
        return self.lyrics_times_edited is not None
