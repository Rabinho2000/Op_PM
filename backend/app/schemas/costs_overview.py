"""Visão geral dos custos de todas as obras (página Custos)."""
from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal

from pydantic import BaseModel


class CostsOverviewTotals(BaseModel):
    projects_count: int
    projects_with_costs: int
    sale_price: Decimal
    expected_cost: Decimal
    expected_margin: Decimal | None
    expected_margin_pct: Decimal | None
    # No período escolhido (data do documento; sem data conta a do registo).
    actual_cost: Decimal
    actual_documents: int
    actual_cost_all_time: Decimal


class CostsOverviewCategory(BaseModel):
    code: str
    label: str
    expected: Decimal
    actual: Decimal


class CostsOverviewMonth(BaseModel):
    month: str  # AAAA-MM
    actual: Decimal
    documents: int


class CostsOverviewYear(BaseModel):
    year: int
    actual: Decimal
    documents: int


class CostsOverviewProject(BaseModel):
    id: uuid.UUID
    name: str
    client_name: str | None
    pm_name: str | None
    lifecycle_status: str | None
    lifecycle_label: str | None
    sale_price: Decimal | None
    expected_cost: Decimal | None
    expected_margin: Decimal | None
    expected_margin_pct: Decimal | None
    actual_cost: Decimal  # no período
    actual_cost_all_time: Decimal
    spent_pct: Decimal | None  # custo real (todo) / custo esperado
    current_margin: Decimal | None  # preço de venda - custo real (todo)
    last_cost_date: dt.date | None


class CostsOverviewRead(BaseModel):
    currency: str = "EUR"
    date_from: dt.date | None
    date_to: dt.date | None
    totals: CostsOverviewTotals
    categories: list[CostsOverviewCategory]
    months: list[CostsOverviewMonth]
    years: list[CostsOverviewYear]
    projects: list[CostsOverviewProject]
