"""Visualizações configuráveis na página de metas (gráficos guardados).

Cada visualização guarda o tipo de gráfico, a métrica, o agrupamento e os
filtros sobre as características dos projetos. Os dados são calculados a
pedido (app/services/goal_charts.py) sobre os projetos visíveis a quem vê.
Criar/editar/apagar exige `performance.manage_goals` (Chefe e Administrador).
"""
from __future__ import annotations

import uuid

from sqlalchemy import JSON, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db import GUID, Base
from app.models.base import TimestampMixin, UUIDPk
from app.models.constraints import vocabulary_check

CHART_TYPES: tuple[str, ...] = ("bar", "line", "scatter", "pie")
CHART_METRICS: tuple[str, ...] = ("projects", "kwp")
CHART_GROUPS: tuple[str, ...] = ("lifecycle_status", "construction_year", "installer", "pm")


class GoalChart(UUIDPk, TimestampMixin, Base):
    __tablename__ = "goal_charts"
    __table_args__ = (
        vocabulary_check("chart_type", CHART_TYPES, name="ck_goal_chart_type"),
        vocabulary_check("metric", CHART_METRICS, name="ck_goal_chart_metric"),
        vocabulary_check("group_by", CHART_GROUPS, name="ck_goal_chart_group_by"),
    )

    title: Mapped[str] = mapped_column(String(160), nullable=False)
    chart_type: Mapped[str] = mapped_column(String(16), nullable=False)
    metric: Mapped[str] = mapped_column(String(16), nullable=False)
    group_by: Mapped[str] = mapped_column(String(32), nullable=False)
    filters: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id", ondelete="SET NULL", name="fk_goal_chart_created_by"), nullable=True
    )


DASHBOARD_WIDGET_KINDS: tuple[str, ...] = (
    "kwp_cumulative",
    "goals_list",
    "goals_progress",
    "goals_comparison",
    "portfolio",
    "yearly",
    "weekly_tasks",
    "goal_chart",
)


class PerformanceDashboard(UUIDPk, TimestampMixin, Base):
    """Disposição do painel de Metas, igual para todos (uma só linha).

    `widgets` é uma lista ordenada de {id, kind, width (1-4 colunas), height
    (s|m|l), chart_id (só goal_chart), settings}. Editar exige
    `performance.manage_goals` (Chefe e Administrador).
    """

    __tablename__ = "performance_dashboards"

    widgets: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    updated_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id", ondelete="SET NULL", name="fk_performance_dashboard_updated_by"), nullable=True
    )
