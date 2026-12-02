"""Custos de todas as obras visíveis: por obra, por categoria, por mês e por ano.

Só entra o que quem pede pode ver: `cost.view` e o âmbito normal de obras (o
PM vê as suas). O período (`date_from`/`date_to`) filtra apenas os custos
reais, pela data do documento (sem data, conta a data do registo); custo
esperado e preço de venda não têm data e são sempre o total da obra.
"""
from __future__ import annotations

import datetime as dt
import uuid
from collections import defaultdict
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy.orm import Session, joinedload

from app.models.project import Project
from app.models.project_costs import (
    COST_CATEGORIES,
    COST_CATEGORY_LABELS,
    ProjectActualCost,
    ProjectCostEstimate,
    ProjectSalePrice,
)
from app.schemas.costs_overview import (
    CostsOverviewCategory,
    CostsOverviewMonth,
    CostsOverviewProject,
    CostsOverviewRead,
    CostsOverviewTotals,
    CostsOverviewYear,
)
from app.security.perm import Perm
from app.security.permissions import AuthContext, can_view_project
from app.services.project_lifecycle import LIFECYCLE_STATUS_LABELS
from app.services.projects import visible_projects_query

ZERO = Decimal("0")


def _pct(part: Decimal | None, whole: Decimal | None) -> Decimal | None:
    if part is None or not whole:
        return None
    return (part / whole * 100).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)


def _chunks(ids: list[uuid.UUID], size: int = 500):
    for start in range(0, len(ids), size):
        yield ids[start : start + size]


def get_costs_overview(
    db: Session, *, ctx: AuthContext, date_from: dt.date | None = None, date_to: dt.date | None = None
) -> CostsOverviewRead:
    ctx.require(Perm.COST_VIEW)
    projects = [
        p for p in visible_projects_query(db, ctx).options(joinedload(Project.pm)).all() if can_view_project(ctx, p)
    ]
    ids = [p.id for p in projects]

    estimates: dict[uuid.UUID, dict[str, Decimal]] = defaultdict(dict)
    sales: dict[uuid.UUID, Decimal] = {}
    actuals: list[ProjectActualCost] = []
    for chunk in _chunks(ids):
        for est in db.query(ProjectCostEstimate).filter(ProjectCostEstimate.project_id.in_(chunk)):
            estimates[est.project_id][est.category] = est.amount
        for sale in db.query(ProjectSalePrice).filter(ProjectSalePrice.project_id.in_(chunk)):
            sales[sale.project_id] = sale.amount
        actuals.extend(db.query(ProjectActualCost).filter(ProjectActualCost.project_id.in_(chunk)))

    def cost_date(row: ProjectActualCost) -> dt.date:
        return row.document_date or row.created_at.date()

    def in_period(day: dt.date) -> bool:
        return (date_from is None or day >= date_from) and (date_to is None or day <= date_to)

    actual_all: dict[uuid.UUID, Decimal] = defaultdict(lambda: ZERO)
    actual_period: dict[uuid.UUID, Decimal] = defaultdict(lambda: ZERO)
    last_date: dict[uuid.UUID, dt.date] = {}
    by_category: dict[str, Decimal] = defaultdict(lambda: ZERO)
    by_month: dict[str, list] = defaultdict(lambda: [ZERO, 0])
    by_year: dict[int, list] = defaultdict(lambda: [ZERO, 0])
    period_docs = 0
    for row in actuals:
        day = cost_date(row)
        actual_all[row.project_id] += row.amount
        if row.project_id not in last_date or day > last_date[row.project_id]:
            last_date[row.project_id] = day
        by_year[day.year][0] += row.amount
        by_year[day.year][1] += 1
        if not in_period(day):
            continue
        period_docs += 1
        actual_period[row.project_id] += row.amount
        by_category[row.category] += row.amount
        month = by_month[f"{day.year:04d}-{day.month:02d}"]
        month[0] += row.amount
        month[1] += 1

    expected_by_category: dict[str, Decimal] = defaultdict(lambda: ZERO)
    rows: list[CostsOverviewProject] = []
    for project in projects:
        est = estimates.get(project.id)
        expected = sum(est.values(), ZERO) if est else None
        for code, amount in (est or {}).items():
            expected_by_category[code] += amount
        sale = sales.get(project.id)
        margin = sale - expected if sale is not None and expected is not None else None
        spent = actual_all.get(project.id, ZERO)
        has_actual = project.id in actual_all
        rows.append(
            CostsOverviewProject(
                id=project.id,
                name=project.name,
                client_name=project.client_name,
                pm_name=project.pm.display_name if project.pm else None,
                lifecycle_status=project.lifecycle_status,
                lifecycle_label=LIFECYCLE_STATUS_LABELS.get(project.lifecycle_status or ""),
                sale_price=sale,
                expected_cost=expected,
                expected_margin=margin,
                expected_margin_pct=_pct(margin, sale),
                actual_cost=actual_period.get(project.id, ZERO),
                actual_cost_all_time=spent,
                spent_pct=_pct(spent, expected) if has_actual else None,
                current_margin=sale - spent if sale is not None and has_actual else None,
                last_cost_date=last_date.get(project.id),
            )
        )
    rows.sort(key=lambda r: (r.expected_cost is None and r.sale_price is None and r.actual_cost_all_time == 0, r.name.casefold()))

    total_sale = sum((r.sale_price for r in rows if r.sale_price is not None), ZERO)
    total_expected = sum((r.expected_cost for r in rows if r.expected_cost is not None), ZERO)
    # Margem esperada só com obras que têm os dois valores (senão engana).
    paired = [r for r in rows if r.sale_price is not None and r.expected_cost is not None]
    paired_sale = sum((r.sale_price for r in paired if r.sale_price is not None), ZERO)
    paired_margin = sum((r.expected_margin for r in paired if r.expected_margin is not None), ZERO) if paired else None

    return CostsOverviewRead(
        date_from=date_from,
        date_to=date_to,
        totals=CostsOverviewTotals(
            projects_count=len(rows),
            projects_with_costs=sum(
                1 for r in rows if r.expected_cost is not None or r.sale_price is not None or r.id in actual_all
            ),
            sale_price=total_sale,
            expected_cost=total_expected,
            expected_margin=paired_margin,
            expected_margin_pct=_pct(paired_margin, paired_sale),
            actual_cost=sum(actual_period.values(), ZERO),
            actual_documents=period_docs,
            actual_cost_all_time=sum(actual_all.values(), ZERO),
        ),
        categories=[
            CostsOverviewCategory(
                code=code,
                label=COST_CATEGORY_LABELS[code],
                expected=expected_by_category.get(code, ZERO),
                actual=by_category.get(code, ZERO),
            )
            for code in COST_CATEGORIES
        ],
        months=[CostsOverviewMonth(month=k, actual=v[0], documents=v[1]) for k, v in sorted(by_month.items())],
        years=[CostsOverviewYear(year=k, actual=v[0], documents=v[1]) for k, v in sorted(by_year.items())],
        projects=rows,
    )
