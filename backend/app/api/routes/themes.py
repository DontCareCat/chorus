import json
import uuid

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import current_user
from app.core.errors import AppError
from app.db.database import get_session
from app.db.models import User, UserTheme
from app.db.models.types import utcnow
from app.schemas.theme import MAX_THEMES, ThemeIn, ThemeOut

router = APIRouter(prefix="/api/themes", tags=["themes"], dependencies=[Depends(current_user)])


def _out(row: UserTheme) -> ThemeOut:
    return ThemeOut(id=row.uuid, name=row.name, base=row.base, **json.loads(row.data))


def _data(body: ThemeIn) -> str:
    return json.dumps({"colors": body.colors.model_dump(), "effects": body.effects.model_dump()}, sort_keys=True)


def _mine(session: Session, me: User, theme_id: str) -> UserTheme:
    row = session.scalar(select(UserTheme).where(UserTheme.user_id == me.id, UserTheme.uuid == theme_id))
    if row is None:
        raise AppError("theme_not_found", "That theme does not exist.", 404)
    return row


@router.get("", response_model=list[ThemeOut])
def list_themes(session: Session = Depends(get_session), me: User = Depends(current_user)):
    return [_out(r) for r in session.scalars(select(UserTheme).where(UserTheme.user_id == me.id).order_by(UserTheme.created_at, UserTheme.id))]


@router.post("", response_model=ThemeOut, status_code=201)
def create_theme(body: ThemeIn, session: Session = Depends(get_session), me: User = Depends(current_user)):
    if session.scalar(select(func.count(UserTheme.id)).where(UserTheme.user_id == me.id)) >= MAX_THEMES:
        raise AppError("too_many_themes", "That is the most themes you can keep. Delete one first.", 409)
    row = UserTheme(user_id=me.id, uuid=str(uuid.uuid4()), name=body.name, base=body.base, data=_data(body))
    session.add(row)
    session.commit()
    return _out(row)


@router.patch("/{theme_id}", response_model=ThemeOut)
def update_theme(theme_id: str, body: ThemeIn, session: Session = Depends(get_session), me: User = Depends(current_user)):
    row = _mine(session, me, theme_id)
    row.name, row.base, row.data, row.updated_at = body.name, body.base, _data(body), utcnow()
    session.commit()
    return _out(row)


@router.delete("/{theme_id}", status_code=204)
def delete_theme(theme_id: str, session: Session = Depends(get_session), me: User = Depends(current_user)):
    session.delete(_mine(session, me, theme_id))
    session.commit()
