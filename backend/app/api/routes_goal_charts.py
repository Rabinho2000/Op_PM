"""Visualizações configuráveis (gráficos) da página de metas.

Ver: performance.view_all / performance.view_own (dados limitados aos projetos visíveis).
Criar/editar/apagar: performance.manage_goals (Chefe de Operações e Administrador).
"""
from __future__ import annotations

import datetime as dt
import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from app.db import get_db
from app.models.goal_chart import GoalChart
from app.security.current_user import get_auth_context
from app.security.perm import Perm
from app.security.permissions import AuthContext
from app.services.goal_charts import chart_data

router = APIRouter(prefix="/api/performance/charts", tags=["performance"])

ChartType = Literal["bar", "line", "scatter", "pie"]
ChartMetric = Literal["projects", "kwp"]
ChartGroup = Literal["lifecycle_status", "construction_year", "installer", "pm"]


class ChartFilters(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lifecycle_statuses: list[str] = Field(default_factory=list, max_length=20)
    construction_years: list[int] = Field(default_factory=list, max_length=50)
    installer_ids: list[str] = Field(default_factory=list, max_length=200)
    pm_person_ids: list[str] = Field(default_factory=list, max_length=200)
    active: Literal["active", "all"] = "active"
    # Só com agrupamento por ano de construção: soma acumulada desde o primeiro ano até
    # ao ano atual (anos sem obras contam 0 e mantêm o total).
    cumulative: bool = False


class ChartConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    chart_type: ChartType
    metric: ChartMetric
    group_by: ChartGroup
    filters: ChartFilters = Field(default_factory=ChartFilters)


class ChartWrite(ChartConfig):
    title: str = Field(min_length=1, max_length=160)


class ChartPointRead(BaseModel):
    key: str
    label: str
    value: float
    count: int


class ChartDataRead(BaseModel):
    points: list[ChartPointRead]
    available_years: list[int]
    project_count: int


class ChartRead(ChartWrite):
    id: uuid.UUID
    sort_order: int
    updated_at: dt.datetime


def _require_view(ctx: AuthContext) -> None:
    if not (ctx.has_permission(Perm.PERFORMANCE_VIEW_ALL) or ctx.has_permission(Perm.PERFORMANCE_VIEW_OWN)):
        raise HTTPException(status_code=403, detail="Sem permissão para ver metas e indicadores.")


def _require_manage(ctx: AuthContext) -> None:
    if not ctx.has_permission(Perm.PERFORMANCE_MANAGE_GOALS):
        raise HTTPException(status_code=403, detail="Só o Chefe de Operações e o Administrador criam visualizações.")


def _read(chart: GoalChart) -> ChartRead:
    return ChartRead(
        id=chart.id,
        title=chart.title,
        chart_type=chart.chart_type,  # type: ignore[arg-type]
        metric=chart.metric,  # type: ignore[arg-type]
        group_by=chart.group_by,  # type: ignore[arg-type]
        filters=ChartFilters(**(chart.filters or {})),
        sort_order=chart.sort_order,
        updated_at=chart.updated_at,
    )


def _chart_or_404(db: Session, chart_id: uuid.UUID) -> GoalChart:
    chart = db.get(GoalChart, chart_id)
    if chart is None:
        raise HTTPException(status_code=404, detail="Visualização não encontrada.")
    return chart


def _data(db: Session, ctx: AuthContext, config: ChartConfig) -> ChartDataRead:
    points, years, count = chart_data(
        db, ctx, metric=config.metric, group_by=config.group_by, filters=config.filters.model_dump()
    )
    return ChartDataRead(
        points=[ChartPointRead(**p.__dict__) for p in points], available_years=years, project_count=count
    )


@router.get("", response_model=list[ChartRead])
def list_charts(db: Session = Depends(get_db), ctx: AuthContext = Depends(get_auth_context)) -> list[ChartRead]:
    _require_view(ctx)
    return [_read(c) for c in db.query(GoalChart).order_by(GoalChart.sort_order, GoalChart.created_at).all()]


@router.post("/preview", response_model=ChartDataRead)
def preview_chart(
    body: ChartConfig, db: Session = Depends(get_db), ctx: AuthContext = Depends(get_auth_context)
) -> ChartDataRead:
    _require_view(ctx)
    return _data(db, ctx, body)


@router.get("/{chart_id}/data", response_model=ChartDataRead)
def chart_data_endpoint(
    chart_id: uuid.UUID, db: Session = Depends(get_db), ctx: AuthContext = Depends(get_auth_context)
) -> ChartDataRead:
    _require_view(ctx)
    return _data(db, ctx, _read(_chart_or_404(db, chart_id)))


@router.post("", response_model=ChartRead, status_code=201)
def create_chart(
    body: ChartWrite, db: Session = Depends(get_db), ctx: AuthContext = Depends(get_auth_context)
) -> ChartRead:
    _require_manage(ctx)
    last = db.query(GoalChart.sort_order).order_by(GoalChart.sort_order.desc()).first()
    chart = GoalChart(
        title=body.title.strip(),
        chart_type=body.chart_type,
        metric=body.metric,
        group_by=body.group_by,
        filters=body.filters.model_dump(),
        sort_order=(last[0] + 1) if last else 0,
        created_by_person_id=ctx.person_id,
    )
    db.add(chart)
    db.commit()
    db.refresh(chart)
    return _read(chart)


@router.put("/{chart_id}", response_model=ChartRead)
def update_chart(
    chart_id: uuid.UUID, body: ChartWrite, db: Session = Depends(get_db), ctx: AuthContext = Depends(get_auth_context)
) -> ChartRead:
    _require_manage(ctx)
    chart = _chart_or_404(db, chart_id)
    chart.title = body.title.strip()
    chart.chart_type = body.chart_type
    chart.metric = body.metric
    chart.group_by = body.group_by
    chart.filters = body.filters.model_dump()
    db.commit()
    db.refresh(chart)
    return _read(chart)


@router.delete("/{chart_id}", status_code=204)
def delete_chart(
    chart_id: uuid.UUID, db: Session = Depends(get_db), ctx: AuthContext = Depends(get_auth_context)
) -> Response:
    _require_manage(ctx)
    db.delete(_chart_or_404(db, chart_id))
    db.commit()
    return Response(status_code=204)
