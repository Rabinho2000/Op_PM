"""HTTP schemas dos custos esperados e preço de venda de uma obra.

Valores monetários em `Decimal` (vão em JSON como texto, ex.: "1234.50")."""
from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, field_validator


class ProjectCostCategoryRead(BaseModel):
    code: str
    label: str
    amount: Decimal | None
    # manual | financial (Excel do Financial); None sem valor.
    source: str | None = None
    # Soma dos custos reais registados nesta categoria (None se nenhum).
    actual_amount: Decimal | None = None


class ProjectActualCostRead(BaseModel):
    id: uuid.UUID
    category: str
    category_label: str
    amount: Decimal
    document_date: dt.date | None
    supplier: str
    document_number: str
    description: str
    source: str
    created_by: str | None
    created_at: dt.datetime
    updated_at: dt.datetime


class ProjectCostsRead(BaseModel):
    currency: str = "EUR"
    categories: list[ProjectCostCategoryRead]
    # Soma das categorias preenchidas; None se nenhuma estiver preenchida.
    expected_cost_total: Decimal | None
    sale_price: Decimal | None
    sale_price_source: str | None = None
    # Preço de venda - custo esperado (só com os dois valores).
    expected_margin: Decimal | None
    # Margem em % do preço de venda, 1 casa decimal.
    expected_margin_pct: Decimal | None
    updated_at: dt.datetime | None
    updated_by: str | None
    can_edit: bool
    # Registar custos reais (compras/faturas); o PM pode, sem mexer no esperado.
    can_edit_actual: bool = False
    # Custos reais (compras/faturas), mais recentes primeiro.
    actual_costs: list[ProjectActualCostRead] = Field(default_factory=list)
    actual_cost_total: Decimal | None = None


# Não negativo, 2 casas decimais, até 9 999 999 999,99 (Numeric(12, 2)).
Money = Annotated[Decimal, Field(ge=0, max_digits=12, decimal_places=2)]


class ProjectCostsUpdate(BaseModel):
    """Só as chaves enviadas mudam (incluindo `sale_price`). `null` apaga o valor."""

    model_config = ConfigDict(extra="forbid")

    categories: dict[str, Money | None] = Field(default_factory=dict)
    sale_price: Money | None = None


class FinancialExcelCategoryPreview(BaseModel):
    code: str
    label: str
    # Valor no Excel (None: a categoria não está no ficheiro e fica como está).
    amount: Decimal | None
    current: Decimal | None


class FinancialExcelPreview(BaseModel):
    """O que a importação vai gravar, para confirmar antes."""

    file_name: str
    client_name: str | None
    categories: list[FinancialExcelCategoryPreview]
    expected_cost_total: Decimal
    file_total: Decimal | None
    sale_price: Decimal | None
    current_sale_price: Decimal | None
    warnings: list[str]


# Pode ser negativo (nota de crédito), nunca zero.
SignedMoney = Annotated[Decimal, Field(max_digits=12, decimal_places=2)]


class ProjectActualCostWrite(BaseModel):
    """Um custo real (compra/fatura). Valor sem IVA."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    category: str
    amount: SignedMoney
    document_date: dt.date | None = None
    supplier: str = Field(default="", max_length=200)
    document_number: str = Field(default="", max_length=100)
    description: str = Field(default="", max_length=2000)

    @field_validator("amount")
    @classmethod
    def _not_zero(cls, value: Decimal) -> Decimal:
        if value == 0:
            raise ValueError("O valor não pode ser zero.")
        return value
