"""HTTP schemas dos custos esperados e preço de venda de uma obra.

Valores monetários em `Decimal` (vão em JSON como texto, ex.: "1234.50")."""
from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field


class ProjectCostCategoryRead(BaseModel):
    code: str
    label: str
    amount: Decimal | None


class ProjectCostsRead(BaseModel):
    currency: str = "EUR"
    categories: list[ProjectCostCategoryRead]
    # Soma das categorias preenchidas; None se nenhuma estiver preenchida.
    expected_cost_total: Decimal | None
    sale_price: Decimal | None
    # Preço de venda - custo esperado (só com os dois valores).
    expected_margin: Decimal | None
    # Margem em % do preço de venda, 1 casa decimal.
    expected_margin_pct: Decimal | None
    updated_at: dt.datetime | None
    updated_by: str | None
    can_edit: bool


# Não negativo, 2 casas decimais, até 9 999 999 999,99 (Numeric(12, 2)).
Money = Annotated[Decimal, Field(ge=0, max_digits=12, decimal_places=2)]


class ProjectCostsUpdate(BaseModel):
    """Só as chaves enviadas mudam (incluindo `sale_price`). `null` apaga o valor."""

    model_config = ConfigDict(extra="forbid")

    categories: dict[str, Money | None] = Field(default_factory=dict)
    sale_price: Money | None = None
