"""Fotografia de perfil: cada pessoa carrega, troca ou remove a sua
(/api/me/photo); qualquer pessoa autenticada pode ver a de outra
(/api/users/{id}/photo), como as iniciais que já aparecem nos avatares."""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from sqlalchemy.orm import Session

from app.db import get_db
from app.models.profile_photo import UserProfilePhoto
from app.security.current_user import get_auth_context
from app.security.permissions import AuthContext
from app.services.file_storage import detect_image_type

router = APIRouter(tags=["profile-photo"])
MAX_PROFILE_PHOTO_BYTES = 512 * 1024
_SOURCES = {"upload", "microsoft"}


def _row(db: Session, user_id: uuid.UUID) -> UserProfilePhoto | None:
    return db.query(UserProfilePhoto).filter(UserProfilePhoto.user_id == user_id).one_or_none()


def _image_response(row: UserProfilePhoto | None) -> Response:
    if row is None:
        raise HTTPException(status_code=404, detail="Sem fotografia de perfil.")
    return Response(
        content=row.data,
        media_type=row.content_type,
        headers={
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, no-cache",
            "X-Photo-Source": row.source,
        },
    )


@router.get("/api/me/photo")
def get_my_photo(db: Session = Depends(get_db), ctx: AuthContext = Depends(get_auth_context)) -> Response:
    return _image_response(_row(db, ctx.user.id))


@router.get("/api/users/{user_id}/photo")
def get_user_photo(
    user_id: uuid.UUID, db: Session = Depends(get_db), ctx: AuthContext = Depends(get_auth_context)
) -> Response:
    return _image_response(_row(db, user_id))


@router.put("/api/me/photo")
async def put_my_photo(
    file: UploadFile = File(...),
    source: str = Form("upload"),
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> dict[str, str]:
    if source not in _SOURCES:
        raise HTTPException(status_code=422, detail="Origem da fotografia inválida.")
    content = await file.read(MAX_PROFILE_PHOTO_BYTES + 1)
    if len(content) > MAX_PROFILE_PHOTO_BYTES:
        raise HTTPException(status_code=413, detail="A fotografia é demasiado grande (máximo 512 KB).")
    detected = detect_image_type(content)
    if detected is None:
        raise HTTPException(status_code=415, detail="Formato não suportado. Use JPG, PNG ou WebP.")
    content_type = detected[0]
    row = _row(db, ctx.user.id)
    if row is None:
        row = UserProfilePhoto(user_id=ctx.user.id, content_type=content_type, source=source, data=content)
        db.add(row)
    else:
        row.content_type = content_type
        row.source = source
        row.data = content
    db.commit()
    return {"content_type": content_type, "source": source}


@router.delete("/api/me/photo", status_code=204)
def delete_my_photo(db: Session = Depends(get_db), ctx: AuthContext = Depends(get_auth_context)) -> None:
    row = _row(db, ctx.user.id)
    if row is not None:
        db.delete(row)
        db.commit()
