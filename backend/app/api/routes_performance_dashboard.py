"""Painel de Metas editável: disposição partilhada dos gráficos e tabelas.

GET devolve a disposição guardada (ou `widgets: null`, e o frontend usa a
disposição por omissão). PUT grava a disposição completa e exige
`performance.manage_goals` (Chefe de Operações e Administrador).
"""
from __future__ import annotations

import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy.orm import Session

from app.db import get_db
from app.models.goal_chart import DASHBOARD_WIDGET_KINDS, GoalChart, PerformanceDashboard
from app.security.current_user import get_auth_context
from app.security.perm import Perm
from app.security.permissions import AuthContext

router = APIRouter(prefix="/api/performance/dashboard", tags=["performance"])

WidgetKind = Literal[
    "kwp_cumulative", "goals_list", "goals_progress", "goals_comparison", "portfolio", "yearly", "weekly_tasks", "goal_chart"
]
assert set(WidgetKind.__args__) == set(DASHBOARD_WIDGET_KINDS)  # type: ignore[attr-defined]


class DashboardWidget(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=64)
    kind: WidgetKind
    width: int = Field(default=4, ge=1, le=4)
    height: Literal["s", "m", "l"] = "m"
    # Altura livre em píxeis (esticar/encolher no modo de edição); substitui `height`.
    height_px: int | None = Field(default=None, ge=160, le=1600)
    chart_id: uuid.UUID | None = None
    settings: dict[str, str | int | bool] = Field(default_factory=dict, max_length=10)

    @model_validator(mode="after")
    def _chart_reference(self) -> "DashboardWidget":
        if (self.kind == "goal_chart") != (self.chart_id is not None):
            raise ValueError("Só os gráficos de metas (goal_chart) indicam chart_id, e indicam-no sempre.")
        return self


class DashboardRead(BaseModel):
    widgets: list[DashboardWidget] | None


class DashboardWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    widgets: list[DashboardWidget] = Field(max_length=60)

    @model_validator(mode="after")
    def _unique_ids(self) -> "DashboardWrite":
        ids = [widget.id for widget in self.widgets]
        if len(ids) != len(set(ids)):
            raise ValueError("Cada elemento do painel precisa de um identificador único.")
        return self


def _require_view(ctx: AuthContext) -> None:
    if not ctx.has_permission(Perm.PERFORMANCE_VIEW_ALL) and not ctx.has_permission(Perm.PERFORMANCE_VIEW_OWN):
        raise HTTPException(status_code=403, detail="Sem permissão para ver metas e indicadores.")


@router.get("", response_model=DashboardRead)
def get_dashboard(db: Session = Depends(get_db), ctx: AuthContext = Depends(get_auth_context)) -> DashboardRead:
    _require_view(ctx)
    row = db.query(PerformanceDashboard).order_by(PerformanceDashboard.created_at).first()
    return DashboardRead(widgets=row.widgets if row else None)


@router.put("", response_model=DashboardRead)
def put_dashboard(
    body: DashboardWrite, db: Session = Depends(get_db), ctx: AuthContext = Depends(get_auth_context)
) -> DashboardRead:
    if not ctx.has_permission(Perm.PERFORMANCE_MANAGE_GOALS):
        raise HTTPException(status_code=403, detail="Só o Chefe de Operações e o Administrador editam o painel de metas.")
    chart_ids = {widget.chart_id for widget in body.widgets if widget.chart_id}
    if chart_ids:
        known = {row[0] for row in db.query(GoalChart.id).filter(GoalChart.id.in_(chart_ids)).all()}
        if chart_ids - known:
            raise HTTPException(status_code=422, detail="O painel refere um gráfico que já não existe.")
    widgets = [widget.model_dump(mode="json") for widget in body.widgets]
    row = db.query(PerformanceDashboard).order_by(PerformanceDashboard.created_at).first()
    if row is None:
        row = PerformanceDashboard(widgets=widgets, updated_by_person_id=ctx.person_id)
        db.add(row)
    else:
        row.widgets = widgets
        row.updated_by_person_id = ctx.person_id
    db.commit()
    return DashboardRead(widgets=body.widgets)


@router.delete("", response_model=DashboardRead)
def reset_dashboard(db: Session = Depends(get_db), ctx: AuthContext = Depends(get_auth_context)) -> DashboardRead:
    """Repõe a disposição por omissão."""
    if not ctx.has_permission(Perm.PERFORMANCE_MANAGE_GOALS):
        raise HTTPException(status_code=403, detail="Só o Chefe de Operações e o Administrador editam o painel de metas.")
    db.query(PerformanceDashboard).delete()
    db.commit()
    return DashboardRead(widgets=None)
