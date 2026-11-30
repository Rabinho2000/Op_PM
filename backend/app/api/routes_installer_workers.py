"""Trabalhadores das empresas instaladoras (dados pessoais, cargo e formações).

Tudo exige `installer.manage` (Chefe de Operações e Administrador): são dados
pessoais de identificação de pessoas externas.
"""
from __future__ import annotations

import datetime as dt
import re
import uuid

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.orm import Session

from app.db import get_db
from app.models.installer import Installer, InstallerTeam
from app.models.installer_worker import InstallerWorker, InstallerWorkerTraining
from app.security.current_user import get_auth_context
from app.security.perm import Perm
from app.security.permissions import AuthContext

router = APIRouter(prefix="/api/installers", tags=["installer-workers"])


def _clean(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    return value or None


class TrainingRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    provider: str
    completed_on: dt.date | None
    expires_on: dt.date | None
    notes: str


class TrainingWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=256)
    provider: str = Field(default="", max_length=256)
    completed_on: dt.date | None = None
    expires_on: dt.date | None = None
    notes: str = Field(default="", max_length=2000)


class WorkerRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    installer_id: uuid.UUID
    team_id: uuid.UUID | None
    full_name: str
    job_title: str
    phone: str | None
    email: str | None
    citizen_card_number: str | None
    citizen_card_expiry: dt.date | None
    nif: str | None
    birth_date: dt.date | None
    social_security_number: str | None
    notes: str
    is_active: bool
    trainings: list[TrainingRead]


class WorkerWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    full_name: str = Field(min_length=1, max_length=256)
    job_title: str = Field(default="", max_length=128)
    team_id: uuid.UUID | None = None
    phone: str | None = Field(default=None, max_length=64)
    email: str | None = Field(default=None, max_length=320)
    citizen_card_number: str | None = Field(default=None, max_length=32)
    citizen_card_expiry: dt.date | None = None
    nif: str | None = Field(default=None, max_length=16)
    birth_date: dt.date | None = None
    social_security_number: str | None = Field(default=None, max_length=32)
    notes: str = Field(default="", max_length=2000)
    is_active: bool = True

    @field_validator("phone", "email", "citizen_card_number", "nif", "social_security_number")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        return _clean(value)

    @field_validator("nif")
    @classmethod
    def _nif(cls, value: str | None) -> str | None:
        if value is not None and not re.fullmatch(r"\d{9}", value.replace(" ", "")):
            raise ValueError("O NIF tem 9 dígitos.")
        return value.replace(" ", "") if value else value

    @field_validator("social_security_number")
    @classmethod
    def _niss(cls, value: str | None) -> str | None:
        if value is not None and not re.fullmatch(r"\d{11}", value.replace(" ", "")):
            raise ValueError("O n.º de Segurança Social tem 11 dígitos.")
        return value.replace(" ", "") if value else value

    @field_validator("email")
    @classmethod
    def _email(cls, value: str | None) -> str | None:
        if value is not None and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", value):
            raise ValueError("Email inválido.")
        return value


def _require_manage(ctx: AuthContext) -> None:
    if not ctx.has_permission(Perm.INSTALLER_MANAGE):
        raise HTTPException(status_code=403, detail="Sem permissão para gerir os trabalhadores dos instaladores.")


def _installer_or_404(db: Session, installer_id: uuid.UUID) -> Installer:
    installer = db.get(Installer, installer_id)
    if installer is None:
        raise HTTPException(status_code=404, detail="Instalador não encontrado.")
    return installer


def _worker_or_404(db: Session, installer_id: uuid.UUID, worker_id: uuid.UUID) -> InstallerWorker:
    worker = db.get(InstallerWorker, worker_id)
    if worker is None or worker.installer_id != installer_id:
        raise HTTPException(status_code=404, detail="Trabalhador não encontrado.")
    return worker


def _check_team(db: Session, installer_id: uuid.UUID, team_id: uuid.UUID | None) -> None:
    if team_id is None:
        return
    team = db.get(InstallerTeam, team_id)
    if team is None or team.installer_id != installer_id:
        raise HTTPException(status_code=422, detail="A equipa não pertence a este instalador.")


def _check_training_dates(body: TrainingWrite) -> None:
    if body.completed_on and body.expires_on and body.expires_on < body.completed_on:
        raise HTTPException(status_code=422, detail="A validade não pode ser anterior à data da formação.")


@router.get("/{installer_id}/workers", response_model=list[WorkerRead])
def list_workers(
    installer_id: uuid.UUID,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> list[InstallerWorker]:
    _require_manage(ctx)
    _installer_or_404(db, installer_id)
    return (
        db.query(InstallerWorker)
        .filter(InstallerWorker.installer_id == installer_id)
        .order_by(InstallerWorker.is_active.desc(), InstallerWorker.full_name)
        .all()
    )


@router.post("/{installer_id}/workers", response_model=WorkerRead, status_code=201)
def create_worker(
    installer_id: uuid.UUID,
    body: WorkerWrite,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> InstallerWorker:
    _require_manage(ctx)
    _installer_or_404(db, installer_id)
    _check_team(db, installer_id, body.team_id)
    worker = InstallerWorker(installer_id=installer_id, **body.model_dump())
    worker.full_name = worker.full_name.strip()
    db.add(worker)
    db.commit()
    db.refresh(worker)
    return worker


@router.put("/{installer_id}/workers/{worker_id}", response_model=WorkerRead)
def update_worker(
    installer_id: uuid.UUID,
    worker_id: uuid.UUID,
    body: WorkerWrite,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> InstallerWorker:
    _require_manage(ctx)
    worker = _worker_or_404(db, installer_id, worker_id)
    _check_team(db, installer_id, body.team_id)
    for field, value in body.model_dump().items():
        setattr(worker, field, value)
    worker.full_name = worker.full_name.strip()
    db.commit()
    db.refresh(worker)
    return worker


@router.delete("/{installer_id}/workers/{worker_id}", status_code=204)
def delete_worker(
    installer_id: uuid.UUID,
    worker_id: uuid.UUID,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> Response:
    """Apaga o trabalhador e as formações (dados pessoais: sem arquivo)."""
    _require_manage(ctx)
    db.delete(_worker_or_404(db, installer_id, worker_id))
    db.commit()
    return Response(status_code=204)


@router.post("/{installer_id}/workers/{worker_id}/trainings", response_model=WorkerRead, status_code=201)
def add_training(
    installer_id: uuid.UUID,
    worker_id: uuid.UUID,
    body: TrainingWrite,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> InstallerWorker:
    _require_manage(ctx)
    worker = _worker_or_404(db, installer_id, worker_id)
    _check_training_dates(body)
    worker.trainings.append(InstallerWorkerTraining(**body.model_dump()))
    db.commit()
    db.refresh(worker)
    return worker


@router.put("/{installer_id}/workers/{worker_id}/trainings/{training_id}", response_model=WorkerRead)
def update_training(
    installer_id: uuid.UUID,
    worker_id: uuid.UUID,
    training_id: uuid.UUID,
    body: TrainingWrite,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> InstallerWorker:
    _require_manage(ctx)
    worker = _worker_or_404(db, installer_id, worker_id)
    _check_training_dates(body)
    training = next((t for t in worker.trainings if t.id == training_id), None)
    if training is None:
        raise HTTPException(status_code=404, detail="Formação não encontrada.")
    for field, value in body.model_dump().items():
        setattr(training, field, value)
    db.commit()
    db.refresh(worker)
    return worker


@router.delete("/{installer_id}/workers/{worker_id}/trainings/{training_id}", response_model=WorkerRead)
def delete_training(
    installer_id: uuid.UUID,
    worker_id: uuid.UUID,
    training_id: uuid.UUID,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> InstallerWorker:
    _require_manage(ctx)
    worker = _worker_or_404(db, installer_id, worker_id)
    training = next((t for t in worker.trainings if t.id == training_id), None)
    if training is None:
        raise HTTPException(status_code=404, detail="Formação não encontrada.")
    worker.trainings.remove(training)
    db.commit()
    db.refresh(worker)
    return worker
