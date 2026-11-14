from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Response, UploadFile
from sqlalchemy.orm import Session

from app.api.deps import current_user
from app.core.errors import AppError
from app.db.database import get_session
from app.db.models import User
from app.services.sync import backup

router = APIRouter(prefix="/api/backup", tags=["backup"], dependencies=[Depends(current_user)])


@router.get("")
def download_backup(session: Session = Depends(get_session), user: User = Depends(current_user)):
    """The account's data (library facts, lyrics choices, games, words, playlists, settings) as one JSON file. No audio."""
    doc = backup.export_backup(session, user)
    name = f"chorus-backup-{datetime.now(timezone.utc).strftime('%Y-%m-%d')}.json"
    import json

    return Response(json.dumps(doc, ensure_ascii=False).encode("utf-8"), media_type="application/json", headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.post("/restore")
def restore_backup(file: UploadFile, session: Session = Depends(get_session), user: User = Depends(current_user)):
    """Replaces this account's games, words, playlists and settings with the file's. What was here is saved in the data folder first. The UI asks first."""
    raw = file.file.read(backup.MAX_BACKUP_BYTES + 1)
    if len(raw) > backup.MAX_BACKUP_BYTES:
        raise AppError("file_too_large", "That backup file is too large.", 413)
    out = backup.restore_backup(session, user, backup.read_backup(raw))
    out.pop("lyrics_to_fetch")  # for the sync runner, not for the client
    return out
