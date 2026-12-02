"""HTTP schemas dos custos esperados e preço de venda de uma obra.

Valores monetários em `Decimal` (vão em JSON como texto, ex.: "1234.50")."""
from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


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
    supplier_nif: str = ""
    gross_amount: Decimal | None = None
    vat_amount: Decimal | None = None
    share_pct: Decimal | None = None
    file_name: str = ""
    created_by: str | None
    created_at: dt.datetime
    updated_at: dt.datetime


class PaymentTermMilestoneRead(BaseModel):
    code: str
    label: str
    pct: Decimal
    # Preço de venda × %; None sem preço de venda.
    amount: Decimal | None
    # Estado da fatura/pagamento (None sem acesso aos pagamentos).
    invoiced: bool | None = None
    received: bool | None = None


class PaymentTermsRead(BaseModel):
    """Faturação por marco desta obra (% do preço de venda, do contrato)."""

    milestones: list[PaymentTermMilestoneRead]
    total_pct: Decimal
    source: str
    file_name: str
    updated_at: dt.datetime | None
    updated_by: str | None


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
    # None: ainda sem % por marco definidas para esta obra.
    payment_terms: PaymentTermsRead | None = None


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


# ---------------------------------------------------------------- documentos (PDF)


class ActualCostDocumentPreview(BaseModel):
    """O que se leu de um PDF (fatura/orçamento/proforma), para rever antes de registar."""

    file_name: str
    reference: str  # "sha256:<hash>": identifica o ficheiro (evita duplicados)
    duplicate: bool  # já registado nesta obra
    # ok | verificar | sem_texto | sem_total | erro
    status: str
    messages: list[str]
    kind: str | None
    document_date: dt.date | None
    document_number: str | None
    supplier: str | None
    supplier_nif: str | None
    total: Decimal | None
    vat: Decimal | None
    net: Decimal | None
    total_label: str | None
    vat_excluded: bool
    # Categoria usada da última vez para este fornecedor (NIF ou nome).
    suggested_category: str | None


Percent = Annotated[Decimal, Field(gt=0, le=100, max_digits=5, decimal_places=2)]


class ActualCostDocumentItem(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    reference: str = Field(pattern=r"^sha256:[0-9a-f]{64}$")
    file_name: str = Field(default="", max_length=255)
    category: str
    # Valor sem IVA do documento (negativo numa nota de crédito).
    net: SignedMoney
    vat: Money | None = None
    total: SignedMoney | None = None
    share_pct: Percent = Decimal("100")
    document_date: dt.date | None = None
    supplier: str = Field(default="", max_length=200)
    supplier_nif: str = Field(default="", max_length=32)
    document_number: str = Field(default="", max_length=100)
    description: str = Field(default="", max_length=2000)

    @field_validator("net")
    @classmethod
    def _net_not_zero(cls, value: Decimal) -> Decimal:
        if value == 0:
            raise ValueError("O valor sem IVA não pode ser zero.")
        return value


class ActualCostDocumentsImport(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[ActualCostDocumentItem] = Field(min_length=1, max_length=50)


class PaymentTermsUpdate(BaseModel):
    """% do preço de venda faturada em cada marco; têm de somar 100 %."""

    model_config = ConfigDict(extra="forbid")

    adjudicacao_pct: Annotated[Decimal, Field(ge=0, le=100, max_digits=5, decimal_places=2)]
    entrada_obra_pct: Annotated[Decimal, Field(ge=0, le=100, max_digits=5, decimal_places=2)]
    fim_obra_pct: Annotated[Decimal, Field(ge=0, le=100, max_digits=5, decimal_places=2)]
    # 5.º marco, só em alguns contratos («30 dias após a entrega da Obra»).
    pos_entrega_pct: Annotated[Decimal, Field(ge=0, le=100, max_digits=5, decimal_places=2)] = Decimal("0")
    certificado_final_pct: Annotated[Decimal, Field(ge=0, le=100, max_digits=5, decimal_places=2)]
    # «contrato»: % lidas do PDF do contrato (revistas por quem grava).
    source: Literal["manual", "contrato"] = "manual"
    file_name: str = Field(default="", max_length=255)
    # Opcional: atualiza também o preço de venda (ex.: o preço do contrato).
    sale_price: Annotated[Decimal, Field(gt=0, max_digits=12, decimal_places=2)] | None = None

    @model_validator(mode="after")
    def _sums_to_100(self) -> PaymentTermsUpdate:
        total = self.adjudicacao_pct + self.entrada_obra_pct + self.fim_obra_pct + self.pos_entrega_pct + self.certificado_final_pct
        if total != 100:
            raise ValueError(f"As percentagens têm de somar 100 % (somam {total} %).")
        return self


class ContractParcelRead(BaseModel):
    letter: str
    pct: Decimal
    text: str
    milestone: str | None
    milestone_label: str | None


class ContractTermsPreview(BaseModel):
    """O que foi lido do contrato (nada gravado)."""

    file_name: str
    # ok | verificar | sem_texto | sem_clausula
    status: str
    price: Decimal | None
    current_sale_price: Decimal | None
    # % por marco (adjudicacao, entrada_obra, fim_obra, pos_entrega, certificado_final).
    milestones: dict[str, Decimal]
    parcels: list[ContractParcelRead]
    messages: list[str]
