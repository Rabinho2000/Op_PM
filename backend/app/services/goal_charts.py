"""Dados das visualizações configuráveis da página de metas.

Calculados a pedido sobre os projetos visíveis a quem vê (visible_projects_query),
para que um gráfico nunca mostre projetos fora do âmbito do utilizador.
"""
from __future__ import annotations

import datetime as dt
import uuid
from collections import defaultdict
from dataclasses import dataclass

from sqlalchemy.orm import Session

from app.models.installer import Installer
from app.models.people import Person
from app.models.project import Project
from app.security.permissions import AuthContext
from app.services.project_lifecycle import LIFECYCLE_STATUSES, LIFECYCLE_STATUS_LABELS
from app.services.projects import visible_projects_query

NO_VALUE = "__none__"


@dataclass(frozen=True)
class ChartPoint:
    key: str
    label: str
    value: float
    count: int


def construction_year(project: Project) -> int | None:
    """Ano de construção: fim da obra; sem ele, início da obra."""
    date = project.work_end_date or project.work_start_date
    return date.year if date else None


def _matches(project: Project, filters: dict) -> bool:
    statuses = filters.get("lifecycle_statuses") or []
    years = filters.get("construction_years") or []
    installers = filters.get("installer_ids") or []
    pms = filters.get("pm_person_ids") or []
    if filters.get("active", "active") == "active" and not project.is_active:
        return False
    if statuses and (project.lifecycle_status or NO_VALUE) not in statuses:
        return False
    if years and construction_year(project) not in years:
        return False
    if installers and str(project.installer_id or NO_VALUE) not in installers:
        return False
    if pms and str(project.pm_person_id or NO_VALUE) not in pms:
        return False
    return True


def _cumulative_by_year(points: list[ChartPoint]) -> list[ChartPoint]:
    """Do primeiro ano com obras até ao ano atual, com o total acumulado em cada ano."""
    by_year = {int(p.key): p for p in points if p.key != NO_VALUE}
    if not by_year:
        return []
    last = max(max(by_year), dt.date.today().year)
    running_value = 0.0
    running_count = 0
    result: list[ChartPoint] = []
    for year in range(min(by_year), last + 1):
        point = by_year.get(year)
        running_value += point.value if point else 0
        running_count += point.count if point else 0
        result.append(ChartPoint(key=str(year), label=str(year), value=round(running_value, 2), count=running_count))
    return result


def chart_data(
    db: Session, ctx: AuthContext, *, metric: str, group_by: str, filters: dict
) -> tuple[list[ChartPoint], list[int], int]:
    """(pontos, anos de construção disponíveis, nº de projetos considerados)."""
    projects = visible_projects_query(db, ctx).filter(Project.deleted_at.is_(None)).all()
    available_years = sorted({y for p in projects if (y := construction_year(p)) is not None})
    selected = [p for p in projects if _matches(p, filters)]

    totals: dict[str, float] = defaultdict(float)
    counts: dict[str, int] = defaultdict(int)
    for project in selected:
        if group_by == "lifecycle_status":
            key = project.lifecycle_status or NO_VALUE
        elif group_by == "construction_year":
            year = construction_year(project)
            key = str(year) if year is not None else NO_VALUE
        elif group_by == "installer":
            key = str(project.installer_id) if project.installer_id else NO_VALUE
        else:
            key = str(project.pm_person_id) if project.pm_person_id else NO_VALUE
        totals[key] += (project.power_kwp or 0.0) if metric == "kwp" else 1
        counts[key] += 1

    labels: dict[str, str] = {}
    if group_by == "installer":
        ids = [uuid.UUID(k) for k in totals if k != NO_VALUE]
        labels = {str(i.id): i.name for i in db.query(Installer).filter(Installer.id.in_(ids)).all()} if ids else {}
    elif group_by == "pm":
        ids = [uuid.UUID(k) for k in totals if k != NO_VALUE]
        labels = {str(p.id): p.display_name for p in db.query(Person).filter(Person.id.in_(ids)).all()} if ids else {}
    elif group_by == "lifecycle_status":
        labels = dict(LIFECYCLE_STATUS_LABELS)

    empty_label = {
        "lifecycle_status": "Sem estado",
        "construction_year": "Sem ano",
        "installer": "Sem instalador",
        "pm": "Sem PM",
    }[group_by]
    points = [
        ChartPoint(
            key=key,
            label=empty_label if key == NO_VALUE else labels.get(key, key),
            value=round(value, 2),
            count=counts[key],
        )
        for key, value in totals.items()
    ]
    if group_by == "construction_year" and filters.get("cumulative"):
        points = _cumulative_by_year(points)
    elif group_by == "construction_year":
        points.sort(key=lambda p: (p.key == NO_VALUE, p.key))
    elif group_by == "lifecycle_status":
        order = {code: i for i, (code, _) in enumerate(LIFECYCLE_STATUSES)}
        points.sort(key=lambda p: order.get(p.key, len(order)))
    else:
        points.sort(key=lambda p: (-p.value, p.label))
    return points, available_years, len(selected)
