"""Caixas de etapas-chave na lista de projetos.

Quatro caixas (visita técnica, projeto eletrotécnico, FPS aprovado e registo
na DGEG) espelham etapas do processo: a caixa está marcada quando todas as
subtarefas da etapa estão feitas, e marcá-la/desmarcá-la marca/desmarca a
etapa inteira (PATCH .../process/stages/{stage_id}/subtasks). Não há estado
próprio — o processo é a única fonte de verdade.

Os títulos reais das etapas não estão no repositório (D-073), por isso cada
caixa encontra a sua etapa:
1. pela configuração ``PROCESS_CHECKPOINT_STAGES`` (``chave=código``), ou
2. pelo título da etapa (sem acentos, sem maiúsculas) contendo uma das
   palavras-chave abaixo.
Uma caixa sem etapa correspondente fica ``None`` (a UI mostra-a desativada).
"""
from __future__ import annotations

import unicodedata
import uuid
from dataclasses import dataclass

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.project import ProjectSubtaskProgress
from app.models.workflow import WorkflowStage, WorkflowSubtask


@dataclass(frozen=True)
class CheckpointSpec:
    key: str
    label: str
    keywords: tuple[str, ...]


CHECKPOINTS: tuple[CheckpointSpec, ...] = (
    CheckpointSpec("visita_tecnica", "Visita técnica", ("visita tecnica",)),
    CheckpointSpec(
        "projeto_eletrotecnico",
        "Projeto eletrotécnico",
        ("projeto eletrotecnico", "projeto electrotecnico", "projeto eletrico", "projeto electrico"),
    ),
    CheckpointSpec("fps", "FPS aprovado", ("fps",)),
    CheckpointSpec("dgeg", "Registo DGEG", ("dgeg",)),
)
CHECKPOINT_KEYS: tuple[str, ...] = tuple(spec.key for spec in CHECKPOINTS)


@dataclass(frozen=True)
class ResolvedCheckpoint:
    spec: CheckpointSpec
    stage: WorkflowStage | None


def _normalize(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text)
    return " ".join("".join(c for c in decomposed if not unicodedata.combining(c)).lower().split())


def _configured_codes(raw: str) -> dict[str, str]:
    codes: dict[str, str] = {}
    for part in raw.split(","):
        key, sep, code = part.partition("=")
        if sep and key.strip() in CHECKPOINT_KEYS and code.strip():
            codes[key.strip()] = code.strip()
    return codes


def resolve_checkpoints(db: Session) -> list[ResolvedCheckpoint]:
    stages = db.query(WorkflowStage).order_by(WorkflowStage.sort_order).all()
    by_code = {stage.code: stage for stage in stages}
    configured = _configured_codes(get_settings().process_checkpoint_stages)
    resolved: list[ResolvedCheckpoint] = []
    for spec in CHECKPOINTS:
        stage = by_code.get(configured[spec.key]) if spec.key in configured else None
        if stage is None and spec.key not in configured:
            stage = next(
                (s for s in stages if any(keyword in _normalize(s.title) for keyword in spec.keywords)),
                None,
            )
        resolved.append(ResolvedCheckpoint(spec=spec, stage=stage))
    return resolved


def checkpoint_states_by_project(
    db: Session, project_ids: list[uuid.UUID], resolved: list[ResolvedCheckpoint] | None = None
) -> dict[uuid.UUID, dict[str, bool | None]]:
    """Estado das caixas de vários projetos em duas queries (nunca uma por projeto)."""
    resolved = resolve_checkpoints(db) if resolved is None else resolved
    stage_ids = [item.stage.id for item in resolved if item.stage is not None]
    empty = {item.spec.key: (False if item.stage is not None else None) for item in resolved}
    result = {pid: dict(empty) for pid in project_ids}
    if not project_ids or not stage_ids:
        return result

    totals = dict(
        db.query(WorkflowSubtask.stage_id, func.count(WorkflowSubtask.id))
        .filter(WorkflowSubtask.stage_id.in_(stage_ids))
        .group_by(WorkflowSubtask.stage_id)
        .all()
    )
    done_rows = (
        db.query(ProjectSubtaskProgress.project_id, WorkflowSubtask.stage_id, func.count(ProjectSubtaskProgress.id))
        .join(WorkflowSubtask, WorkflowSubtask.id == ProjectSubtaskProgress.subtask_id)
        .filter(
            ProjectSubtaskProgress.project_id.in_(project_ids),
            ProjectSubtaskProgress.done.is_(True),
            WorkflowSubtask.stage_id.in_(stage_ids),
        )
        .group_by(ProjectSubtaskProgress.project_id, WorkflowSubtask.stage_id)
        .all()
    )
    done = {(pid, sid): count for pid, sid, count in done_rows}
    for pid in project_ids:
        for item in resolved:
            if item.stage is None:
                continue
            total = totals.get(item.stage.id, 0)
            result[pid][item.spec.key] = total > 0 and done.get((pid, item.stage.id), 0) >= total
    return result
