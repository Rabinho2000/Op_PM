"""Layout FV: a ferramenta Solcor PV Layout dentro do Op_PM.

- GET /api/pv-layout-tool: o HTML da ferramenta (ficheiro privado fora do
  Git, `PV_LAYOUT_TOOL_FILE`), para o iframe isolado do frontend;
- /api/projects/{id}/pv-layout: o que a ferramenta guardava no browser,
  agora guardado por obra (ver app/models/pv_layout.py). Ver quem vê a obra;
  guardar quem a pode editar;
- GET /api/pv-layouts: obras com layouts, para a página do menu.
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
import stat as stat_module
import threading
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db import get_db
from app.models.project import Project
from app.models.pv_layout import ProjectPvLayout, ProjectPvLayoutRecord
from app.security.current_user import get_auth_context
from app.security.permissions import AuthContext, can_edit_project, can_view_project

logger = logging.getLogger(__name__)
router = APIRouter(tags=["pv-layout"])

MAX_TOOL_BYTES = 8 * 1024 * 1024
MAX_STORAGE_CHARS = 8 * 1024 * 1024
MAX_STORAGE_KEYS = 40
MAX_RECORD_CHARS = 20 * 1024 * 1024
MAX_RECORDS_PER_PROJECT = 50

_STORAGE_KEY = re.compile(r"^solcor-fv-[a-z0-9-]{1,40}$")
_RECORD_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_DATA_IMAGE = re.compile(r"^data:image/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$")
_RECORD_FIELDS = {"id", "name", "updated", "state", "img", "thumb", "mods", "kwp"}

_UNAVAILABLE = "A ferramenta Layout FV não está instalada neste servidor."
_NOT_FOUND = "Projeto não encontrado."
_READ_ONLY = "Sem permissão para alterar o layout desta obra."


# ---------------------------------------------------------------- ferramenta


@dataclass(frozen=True)
class _CachedTool:
    path: Path
    mtime_ns: int
    size: int
    sha256: str
    html: str


_cache_lock = threading.Lock()
_cache: _CachedTool | None = None


class PvLayoutToolRead(BaseModel):
    version: str
    sha256: str
    html: str


def _load_tool(path: Path) -> _CachedTool | None:
    global _cache
    try:
        info = path.stat()
    except (OSError, ValueError):
        return None
    if not stat_module.S_ISREG(info.st_mode) or info.st_size > MAX_TOOL_BYTES:
        return None
    with _cache_lock:
        cached = _cache
        if cached and cached.path == path and cached.mtime_ns == info.st_mtime_ns and cached.size == info.st_size:
            return cached
        try:
            content = path.read_bytes()[: MAX_TOOL_BYTES + 1]
            html = content.decode("utf-8")
        except (OSError, ValueError, UnicodeDecodeError):
            return None
        if len(content) > MAX_TOOL_BYTES:
            return None
        cached = _CachedTool(
            path=path,
            mtime_ns=info.st_mtime_ns,
            size=info.st_size,
            sha256=hashlib.sha256(content).hexdigest(),
            html=html,
        )
        _cache = cached
        return cached


@router.get("/api/pv-layout-tool", response_model=PvLayoutToolRead)
def get_pv_layout_tool(
    response: Response,
    ctx: AuthContext = Depends(get_auth_context),
    settings: Settings = Depends(get_settings),
) -> PvLayoutToolRead:
    path = settings.pv_layout_tool_file
    tool = _load_tool(path) if path is not None else None
    if tool is None:
        if path is not None:
            logger.warning("Ferramenta Layout FV indisponível (PV_LAYOUT_TOOL_FILE)")
        raise HTTPException(status_code=503, detail=_UNAVAILABLE)
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return PvLayoutToolRead(version=f"pv-layout@{tool.sha256[:12]}", sha256=tool.sha256, html=tool.html)


# ---------------------------------------------------------------- dados por obra


class PvLayoutStorageWrite(BaseModel):
    storage: dict[str, str] = Field(default_factory=dict)


class PvLayoutRecordWrite(BaseModel):
    record: dict[str, Any]
    # A ferramenta reenvia a imagem de fundo a cada gravação; o frontend só a
    # manda quando muda e pede para manter a que já está guardada.
    keep_image: bool = False


def _project(db: Session, ctx: AuthContext, project_id: uuid.UUID, *, edit: bool) -> Project:
    project = db.get(Project, project_id)
    if project is None or not can_view_project(ctx, project):
        raise HTTPException(status_code=404, detail=_NOT_FOUND)
    if edit and not can_edit_project(ctx, project):
        raise HTTPException(status_code=403, detail=_READ_ONLY)
    return project


def _record_payload(row: ProjectPvLayoutRecord) -> dict[str, Any]:
    try:
        extra = json.loads(row.extra_json or "{}")
    except ValueError:
        extra = {}
    if not isinstance(extra, dict):
        extra = {}
    return {
        **extra,
        "id": row.record_id,
        "name": row.name,
        "updated": row.client_updated,
        "state": row.state,
        "img": row.image,
        "thumb": row.thumb,
        "mods": row.modules,
        "kwp": row.kwp,
    }


def _optional_image(value: object, field: str) -> str | None:
    if value is None or value == "":
        return None
    if not isinstance(value, str) or not _DATA_IMAGE.match(value):
        raise HTTPException(status_code=422, detail=f"Campo {field} inválido: tem de ser uma imagem.")
    return value


def _number(value: object, *, integer: bool, limit: float = 1e9) -> float | int:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value or value < 0:
        return 0
    if integer:
        return int(min(value, limit))
    return float(min(value, limit))


@router.get("/api/projects/{project_id}/pv-layout")
def get_project_pv_layout(
    project_id: uuid.UUID,
    response: Response,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> dict[str, Any]:
    project = _project(db, ctx, project_id, edit=False)
    layout = db.query(ProjectPvLayout).filter(ProjectPvLayout.project_id == project_id).one_or_none()
    storage: dict[str, str] = {}
    if layout is not None:
        try:
            loaded = json.loads(layout.storage_json or "{}")
            if isinstance(loaded, dict):
                storage = {k: v for k, v in loaded.items() if isinstance(k, str) and isinstance(v, str)}
        except ValueError:
            storage = {}
    rows = (
        db.query(ProjectPvLayoutRecord)
        .filter(ProjectPvLayoutRecord.project_id == project_id)
        .order_by(ProjectPvLayoutRecord.client_updated.desc())
        .all()
    )
    response.headers["Cache-Control"] = "private, no-store"
    return {
        "project_id": str(project.id),
        "project_name": project.name,
        "address": project.address,
        "can_edit": can_edit_project(ctx, project),
        "storage": storage,
        "records": [_record_payload(row) for row in rows],
    }


@router.put("/api/projects/{project_id}/pv-layout/storage", status_code=204)
def put_project_pv_layout_storage(
    project_id: uuid.UUID,
    body: PvLayoutStorageWrite,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> Response:
    _project(db, ctx, project_id, edit=True)
    if len(body.storage) > MAX_STORAGE_KEYS:
        raise HTTPException(status_code=422, detail="Demasiadas chaves de configuração.")
    for key in body.storage:
        if not _STORAGE_KEY.match(key):
            raise HTTPException(status_code=422, detail="Chave de configuração inválida.")
    encoded = json.dumps(body.storage, ensure_ascii=False, separators=(",", ":"))
    if len(encoded) > MAX_STORAGE_CHARS:
        raise HTTPException(status_code=413, detail="Configuração do layout demasiado grande.")
    layout = db.query(ProjectPvLayout).filter(ProjectPvLayout.project_id == project_id).one_or_none()
    if layout is None:
        layout = ProjectPvLayout(project_id=project_id)
        db.add(layout)
    layout.storage_json = encoded
    layout.updated_by_user_id = ctx.user.id
    db.commit()
    return Response(status_code=204)


@router.put("/api/projects/{project_id}/pv-layout/records/{record_id}")
def put_project_pv_layout_record(
    project_id: uuid.UUID,
    record_id: str,
    body: PvLayoutRecordWrite,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> dict[str, Any]:
    _project(db, ctx, project_id, edit=True)
    if not _RECORD_ID.match(record_id):
        raise HTTPException(status_code=422, detail="Identificador do layout inválido.")
    record = body.record
    if record.get("id") not in (None, record_id):
        raise HTTPException(status_code=422, detail="O identificador do layout não corresponde.")
    state = record.get("state", "")
    if not isinstance(state, str):
        raise HTTPException(status_code=422, detail="Estado do layout inválido.")
    raw_name = record.get("name")
    name: str = raw_name if isinstance(raw_name, str) else "Projeto"
    image = None if body.keep_image else _optional_image(record.get("img"), "img")
    thumb = _optional_image(record.get("thumb"), "thumb")
    extra = {k: v for k, v in record.items() if k not in _RECORD_FIELDS}
    extra_json = json.dumps(extra, ensure_ascii=False, separators=(",", ":"))
    size = len(state) + len(image or "") + len(thumb or "") + len(extra_json)
    if size > MAX_RECORD_CHARS:
        raise HTTPException(status_code=413, detail="Layout demasiado grande para guardar (imagem de fundo grande demais?).")

    row = (
        db.query(ProjectPvLayoutRecord)
        .filter(ProjectPvLayoutRecord.project_id == project_id, ProjectPvLayoutRecord.record_id == record_id)
        .one_or_none()
    )
    if row is None:
        count = db.query(ProjectPvLayoutRecord).filter(ProjectPvLayoutRecord.project_id == project_id).count()
        if count >= MAX_RECORDS_PER_PROJECT:
            raise HTTPException(status_code=422, detail="Esta obra já tem o número máximo de layouts.")
        row = ProjectPvLayoutRecord(project_id=project_id, record_id=record_id)
        db.add(row)
    elif body.keep_image:
        image = row.image
    row.name = name.strip()[:200] or "Projeto"
    row.state = state
    row.image = image
    row.thumb = thumb
    row.modules = int(_number(record.get("mods"), integer=True))
    row.kwp = float(_number(record.get("kwp"), integer=False))
    row.client_updated = int(_number(record.get("updated"), integer=True, limit=2**62))
    row.extra_json = extra_json
    row.updated_by_user_id = ctx.user.id
    db.commit()
    return {"id": record_id, "name": row.name}


@router.delete("/api/projects/{project_id}/pv-layout/records/{record_id}", status_code=204)
def delete_project_pv_layout_record(
    project_id: uuid.UUID,
    record_id: str,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> Response:
    _project(db, ctx, project_id, edit=True)
    db.query(ProjectPvLayoutRecord).filter(
        ProjectPvLayoutRecord.project_id == project_id, ProjectPvLayoutRecord.record_id == record_id
    ).delete(synchronize_session=False)
    db.commit()
    return Response(status_code=204)


@router.get("/api/pv-layouts")
def list_pv_layouts(
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> list[dict[str, Any]]:
    """Obras com pelo menos um layout, visíveis para quem pede."""
    rows = (
        db.query(ProjectPvLayoutRecord, Project)
        .join(Project, Project.id == ProjectPvLayoutRecord.project_id)
        .filter(Project.deleted_at.is_(None))
        .order_by(ProjectPvLayoutRecord.updated_at.desc())
        .all()
    )
    out: dict[uuid.UUID, dict[str, Any]] = {}
    visible: dict[uuid.UUID, bool] = {}
    for record, project in rows:
        if project.id not in visible:
            visible[project.id] = can_view_project(ctx, project)
        if not visible[project.id]:
            continue
        item = out.get(project.id)
        if item is None:
            item = out[project.id] = {
                "project_id": str(project.id),
                "project_name": project.name,
                "client_name": project.client_name,
                "layouts": 0,
                # Do layout mais recente (os outros costumam ser variantes).
                "modules": record.modules,
                "kwp": record.kwp,
                "updated_at": record.updated_at.isoformat() if record.updated_at else None,
                "thumb": record.thumb,
                "latest_name": record.name,
            }
        item["layouts"] += 1
    return list(out.values())
