"""Audio sync (plan §0 and §6): song files travel through a visible "Chorus" folder in the person's Drive (scope drive.file), one file per song named
`<artist> - <title>.<ext>`, found again by `appProperties.sha256`. Files over 200 MB and YouTube songs stay where they are. Uploads are resumable (8 MB
pieces, and an interrupted one goes on where it stopped); a downloaded file is checked against its SHA-256 before the cloud song takes it over."""
import hashlib
import json
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings as env
from app.db.models import Song, SongSource, SyncState, User
from app.services.library.scanner import register_song
from app.services.library.storage import check_extension
from app.services.sync.google import DriveError, Drive, QuotaExceeded
from app.core.errors import AppError

FOLDER_NAME = "Chorus"
FOLDER_QUERY = "appProperties has { key='chorusFolder' and value='1' } and mimeType = 'application/vnd.google-apps.folder' and trashed = false"
MAX_BYTES = 200 * 1024 * 1024
CHUNK = 8 * 1024 * 1024  # a multiple of 256 KiB, as Drive wants
UPLOADABLE = (SongSource.library, SongSource.import_, SongSource.upload)


_bad: set[str] = set()  # files that came down as something else than their hash says: not fetched again until the app restarts


class Stopped(Exception):
    """Audio sync was switched off (or the app is closing) while a file was moving."""


@dataclass
class Progress:
    """What the progress row shows."""

    direction: str = "up"  # up | down
    done: int = 0
    total: int = 0
    bytes_done: int = 0
    bytes_total: int = 0
    current: str = ""

    def as_dict(self) -> dict:
        return {"direction": self.direction, "done": self.done, "total": self.total, "bytes_done": self.bytes_done, "bytes_total": self.bytes_total, "current": self.current}


@dataclass
class AudioResult:
    uploaded: int = 0
    downloaded: int = 0
    skipped_big: int = 0
    failed: list[str] = field(default_factory=list)
    interrupted: bool = False  # stopped before everything was done (audio switched off, or a round was waiting its turn)


def file_name(song: Song, ext: str) -> str:
    """`<artist> - <title>.<ext>`, safe as a file name."""
    base = f"{song.artist} - {song.title}" if song.artist else song.title
    base = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", base)
    return f"{' '.join(base.split())[:150] or 'song'}{ext}"


def find_folder(drive: Drive) -> dict | None:
    found = drive.list(FOLDER_QUERY, fields="id,name,appProperties", spaces="drive")
    return found[0] if found else None


def ensure_folder(drive: Drive) -> str:
    folder = find_folder(drive)
    return folder["id"] if folder else drive.create_folder(FOLDER_NAME, {"chorusFolder": "1"})["id"]


def remote_files(drive: Drive, folder_id: str) -> dict[str, dict]:
    """The files in the Chorus folder by SHA-256."""
    out: dict[str, dict] = {}
    for f in drive.list(f"'{folder_id}' in parents and trashed = false", spaces="drive"):
        sha = (f.get("appProperties") or {}).get("sha256")
        if sha:
            out[sha] = f
    return out


def uploadable(session: Session) -> list[Song]:
    out = []
    for s in session.scalars(select(Song).where(Song.removed.is_(False), Song.source.in_(UPLOADABLE), Song.available.is_(True)).order_by(Song.id)):
        if s.file_path and Path(s.file_path).is_file():
            out.append(s)
    return out


def _upload(drive: Drive, st: SyncState, session: Session, song: Song, folder_id: str, step: Callable[[int], None]) -> None:
    path = Path(song.file_path)
    size = path.stat().st_size
    props = {"sha256": song.content_hash, "size": str(size)}
    url, offset = None, 0
    saved = json.loads(st.audio_upload) if st.audio_upload else None
    if saved and saved.get("sha") == song.content_hash and saved.get("size") == size:  # an interrupted upload of this very file: ask where it stopped
        try:
            got = drive.resumable_offset(saved["url"], size)
            if isinstance(got, dict):
                st.audio_upload = None
                session.commit()
                return  # it had arrived after all
            url, offset = saved["url"], got
        except DriveError:
            url = None  # the session is gone (they last a week): start again
    if url is None:
        url = drive.resumable_start(file_name(song, path.suffix.lower()), size, props, folder_id)
        st.audio_upload = json.dumps({"sha": song.content_hash, "size": size, "url": url})
        session.commit()
    step(offset)
    with path.open("rb") as f:
        while offset < size:
            f.seek(offset)
            piece = f.read(CHUNK)
            got = drive.resumable_put(url, offset, piece, size)
            offset = size if isinstance(got, dict) else got  # Drive says how much it kept (it may be less than was sent): the next piece starts there
            step(offset)
    st.audio_upload = None
    session.commit()


def _download(drive: Drive, file: dict, song: Song, session: Session, step: Callable[[int], None]) -> bool:
    """Fetch a cloud song's file, check its SHA-256, and let the song take it over. False when what came is not the file (it is left alone)."""
    media = Path(env.media_dir).resolve()
    tmp_dir = media / ".sync-tmp"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    ext = Path(file.get("name", "")).suffix.lower()
    try:
        check_extension(f"x{ext}")
    except AppError:
        return False
    tmp = tmp_dir / f"{song.content_hash}{ext}"
    digest, got = hashlib.sha256(), 0
    try:
        with tmp.open("wb") as out:
            for piece in drive.stream_media(file["id"]):
                out.write(piece)
                digest.update(piece)
                got += len(piece)
                step(got)
        if digest.hexdigest() != song.content_hash:
            return False
        register_song(session, tmp, SongSource.import_, song.language, media, song.content_hash)  # a cloud song takes the file over (copied into the media folder)
        return True
    finally:
        tmp.unlink(missing_ok=True)


def sync_audio(
    session: Session, user: User, drive: Drive, progress: Callable[[Progress | None], None] = lambda p: None, should_stop: Callable[[], bool] = lambda: False,
) -> AudioResult:
    """One audio pass: upload the files Drive does not have, then download the cloud songs whose file Drive has. Stops at once when audio is switched off.
    A full Drive stops the uploads (state `audio_error = quota`) and the downloads still run."""
    from app.services.sync.cloud import get_state

    out = AudioResult()
    st = get_state(session, user)
    if st is None or not st.audio_enabled:
        return out

    def check() -> None:
        session.refresh(st)
        if not st.audio_enabled or should_stop():
            raise Stopped

    try:
        check()
        folder_id = ensure_folder(drive)
        remote = remote_files(drive, folder_id)
        mine = uploadable(session)
        todo_up, big = [], 0
        for s in mine:
            if s.content_hash in remote:
                continue
            if Path(s.file_path).stat().st_size > MAX_BYTES:
                big += 1
                continue
            todo_up.append(s)
        out.skipped_big = big
        todo_down = [s for s in session.scalars(select(Song).where(Song.removed.is_(False), Song.source == SongSource.cloud).order_by(Song.id)) if s.content_hash in remote and s.content_hash not in _bad]
        if todo_up:
            p = Progress("up", 0, len(todo_up), 0, sum(Path(s.file_path).stat().st_size for s in todo_up))
            base = 0
            try:
                for s in todo_up:
                    size = Path(s.file_path).stat().st_size
                    p.current = f"{s.title} · {size // (1024 * 1024)} MB" if size >= 1024 * 1024 else s.title

                    def step(done: int, base=base) -> None:
                        p.bytes_done = base + done
                        progress(p)
                        check()

                    _upload(drive, st, session, s, folder_id, step)
                    base += size
                    p.done += 1
                    p.bytes_done = base
                    out.uploaded += 1
                    progress(p)
                if st.audio_error:
                    st.audio_error = None
                    session.commit()
            except QuotaExceeded:
                st.audio_error = "quota"
                session.commit()
        elif st.audio_error:
            st.audio_error = None  # nothing left to send: nothing is stopped
            session.commit()
        if todo_down:
            p = Progress("down", 0, len(todo_down), 0, sum(int(remote[s.content_hash].get("size") or 0) for s in todo_down))
            base = 0
            for s in todo_down:
                f = remote[s.content_hash]
                size = int(f.get("size") or 0)
                p.current = f"{s.title} · {size // (1024 * 1024)} MB" if size >= 1024 * 1024 else s.title

                def step(done: int, base=base) -> None:
                    p.bytes_done = base + done
                    progress(p)
                    check()

                if _download(drive, f, s, session, step):
                    out.downloaded += 1
                else:
                    _bad.add(s.content_hash)
                    out.failed.append(s.content_hash)  # not the file the hash says: left as a cloud song, looked at again next time
                base += size
                p.done += 1
                p.bytes_done = base
                progress(p)
    except Stopped:
        out.interrupted = True
    finally:
        progress(None)
    return out
