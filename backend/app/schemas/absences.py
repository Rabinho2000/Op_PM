from __future__ import annotations

import datetime as dt
import uuid
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

# Espelham `ABSENCE_TYPES/ABSENCE_STATUSES` (app/models/absence.py); ver `tests/test_schema_literals.py`.
AbsenceTypeValue = Literal["ferias", "baixa_medica", "outro", "aniversario"]
AbsenceStatusValue = Literal["pendente", "aprovada", "rejeitada", "cancelada"]


class AbsenceOverlapRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    start_date: dt.date
    end_date: dt.date
    type: AbsenceTypeValue
    status: AbsenceStatusValue


class WorkOverlapRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    lifecycle_status: str | None
    work_start_date: dt.date
    work_end_date: dt.date


class AbsenceRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    person_id: uuid.UUID
    start_date: dt.date
    end_date: dt.date
    working_days: int | None = None
    type: AbsenceTypeValue
    note: str
    status: AbsenceStatusValue
    created_by_person_id: uuid.UUID | None
    decided_by_person_id: uuid.UUID | None
    decided_at: dt.datetime | None
    decision_note: str
    cancelled_by_person_id: uuid.UUID | None
    cancelled_at: dt.datetime | None
    created_at: dt.datetime
    updated_at: dt.datetime

    person_display_name: str | None = None
    decided_by_display_name: str | None = None
    cancelled_by_display_name: str | None = None
    # Informação contextual para quem aprova. É calculada em bloco no serviço;
    # para os restantes perfis fica vazia, sem alargar a informação exposta.
    overlapping_absences: list[AbsenceOverlapRead] = Field(default_factory=list)
    overlapping_absences_count: int = 0
    overlapping_projects: list[WorkOverlapRead] = Field(default_factory=list)
    overlapping_projects_count: int = 0
    # Para quem aprova: saldo anual da pessoa no ano da ausência (já descontadas as
    # aprovadas) e quanto fica se esta for aprovada. Nulos para os outros perfis.
    balance_remaining_days: int | None = None
    balance_after_approval_days: int | None = None
    # Permissões efetivas do utilizador atual (D-051) — só para a UI.
    can_approve: bool = False
    can_reject: bool = False
    can_cancel: bool = False


class AbsenceCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    person_id: uuid.UUID
    start_date: dt.date
    end_date: dt.date
    type: str = "ferias"
    note: str = ""


class AbsenceDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note: str = Field(min_length=1)


class AbsenceUpdate(BaseModel):
    """Só a nota é editável depois de criada.

    Alterar datas/pessoa/tipo exige cancelar e criar de novo; as transições de
    estado têm endpoints explícitos para não permitir auto-aprovação por PATCH.
    """

    model_config = ConfigDict(extra="forbid")

    note: str | None = None
