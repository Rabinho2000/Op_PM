"""Custo esperado por categoria do Financial e preço de venda de cada obra.

As categorias são as do Financial (`1_solar_panels`, `2_inverters`, ...), com o
código guardado tal como lá aparece, para a importação futura (pasta OneDrive
da obra) poder casar linha a linha. Valores em `Numeric`, nunca `Float` (ver
`app/models/cost.py:MONEY`).
"""
from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal

from sqlalchemy import Date, ForeignKey, Numeric, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base, GUID
from app.models.base import TimestampMixin, UUIDPk
from app.models.constraints import vocabulary_check
from app.models.people import Person

# Ordem e códigos do Financial (não há 17 nem 18).
COST_CATEGORIES: tuple[str, ...] = (
    "1_solar_panels",
    "2_inverters",
    "3_structure",
    "4_labor",
    "5_DC_cable",
    "6_elec_cabinet",
    "7_elec_material",
    "8_safety",
    "9_certif_meter",
    "10_battery",
    "11_chargers",
    "12_civil_works",
    "13_roof",
    "14_taxes",
    "15_comission",
    "16_other",
    "19_Maintenance",
    "20_Transport",
)

COST_CATEGORY_LABELS: dict[str, str] = {
    "1_solar_panels": "Painéis solares",
    "2_inverters": "Inversores",
    "3_structure": "Estrutura",
    "4_labor": "Mão de obra",
    "5_DC_cable": "Cabo DC",
    "6_elec_cabinet": "Quadros elétricos",
    "7_elec_material": "Material elétrico",
    "8_safety": "Segurança",
    "9_certif_meter": "Certificação e contador",
    "10_battery": "Baterias",
    "11_chargers": "Carregadores",
    "12_civil_works": "Construção civil",
    "13_roof": "Cobertura",
    "14_taxes": "Taxas",
    "15_comission": "Comissões",
    "16_other": "Outros",
    "19_Maintenance": "Manutenção",
    "20_Transport": "Transporte",
}

# manual: escrito no Op_PM; financial: importado (pasta OneDrive / export).
COST_SOURCES: tuple[str, ...] = ("manual", "financial")

MONEY = Numeric(12, 2)


class ProjectCostEstimate(UUIDPk, TimestampMixin, Base):
    __tablename__ = "project_cost_estimates"
    __table_args__ = (
        vocabulary_check("category", COST_CATEGORIES, name="ck_project_cost_estimate_category"),
        vocabulary_check("source", COST_SOURCES, name="ck_project_cost_estimate_source"),
        UniqueConstraint("project_id", "category", name="uq_project_cost_estimate_category"),
    )

    project_id: Mapped[uuid.UUID] = mapped_column(
        GUID(), ForeignKey("projects.id", ondelete="CASCADE", name="fk_project_cost_estimate_project"), nullable=False, index=True
    )
    category: Mapped[str] = mapped_column(String(32), nullable=False)
    amount: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    source: Mapped[str] = mapped_column(String(16), nullable=False, default="manual")
    updated_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id", ondelete="SET NULL", name="fk_project_cost_estimate_person"), nullable=True
    )


class ProjectSalePrice(UUIDPk, TimestampMixin, Base):
    """Preço de venda ao cliente (Financial / contrato de prestação de serviços)."""

    __tablename__ = "project_sale_prices"
    __table_args__ = (
        vocabulary_check("source", COST_SOURCES, name="ck_project_sale_price_source"),
        UniqueConstraint("project_id", name="uq_project_sale_price_project"),
    )

    project_id: Mapped[uuid.UUID] = mapped_column(
        GUID(), ForeignKey("projects.id", ondelete="CASCADE", name="fk_project_sale_price_project"), nullable=False
    )
    amount: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    source: Mapped[str] = mapped_column(String(16), nullable=False, default="manual")
    updated_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id", ondelete="SET NULL", name="fk_project_sale_price_person"), nullable=True
    )
    updated_by_person: Mapped[Person | None] = relationship(lazy="joined", foreign_keys=[updated_by_person_id])


# manual: registado no Op_PM; documento: lido de um PDF carregado (fatura,
# orçamento, proforma); onedrive: lido da pasta de proformas da obra (futuro).
ACTUAL_COST_SOURCES: tuple[str, ...] = ("manual", "documento", "onedrive")


class ProjectActualCost(UUIDPk, TimestampMixin, Base):
    """Custo real de uma obra: uma compra/fatura (ou proforma), com categoria do
    Financial. Valor sem IVA; negativo para notas de crédito."""

    __tablename__ = "project_actual_costs"
    __table_args__ = (
        vocabulary_check("category", COST_CATEGORIES, name="ck_project_actual_cost_category"),
        vocabulary_check("source", ACTUAL_COST_SOURCES, name="ck_project_actual_cost_source"),
        # O mesmo ficheiro da pasta OneDrive não entra duas vezes.
        UniqueConstraint("project_id", "source_reference", name="uq_project_actual_cost_source_ref"),
    )

    project_id: Mapped[uuid.UUID] = mapped_column(
        GUID(), ForeignKey("projects.id", ondelete="CASCADE", name="fk_project_actual_cost_project"), nullable=False, index=True
    )
    category: Mapped[str] = mapped_column(String(32), nullable=False)
    amount: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    document_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    supplier: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    document_number: Mapped[str] = mapped_column(String(100), nullable=False, default="")
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # NIF do fornecedor (para reconhecer o fornecedor e sugerir a categoria).
    supplier_nif: Mapped[str] = mapped_column(String(32), nullable=False, default="")
    # Valores do documento: total (com IVA, se o tiver), IVA e a % que conta
    # para esta obra. `amount` = sem IVA × % (o que entra no custo real).
    gross_amount: Mapped[Decimal | None] = mapped_column(MONEY, nullable=True)
    vat_amount: Mapped[Decimal | None] = mapped_column(MONEY, nullable=True)
    share_pct: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), nullable=True)
    file_name: Mapped[str] = mapped_column(String(255), nullable=False, default="")
    source: Mapped[str] = mapped_column(String(16), nullable=False, default="manual")
    # Origem: "sha256:<hash>" do PDF carregado, ou caminho/id no OneDrive;
    # None quando é manual. O mesmo documento não entra duas vezes na obra.
    source_reference: Mapped[str | None] = mapped_column(String(512), nullable=True)
    created_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id", ondelete="SET NULL", name="fk_project_actual_cost_created_by"), nullable=True
    )
    updated_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id", ondelete="SET NULL", name="fk_project_actual_cost_updated_by"), nullable=True
    )
    created_by_person: Mapped[Person | None] = relationship(lazy="joined", foreign_keys=[created_by_person_id])


# Faturação por marco (% do preço de venda), conforme o contrato de prestação
# de serviços de cada obra. manual: escrito no Op_PM; contrato: lido do PDF.
PAYMENT_TERMS_SOURCES: tuple[str, ...] = ("manual", "contrato")
PERCENT = Numeric(5, 2)


class ProjectPaymentTerms(UUIDPk, TimestampMixin, Base):
    __tablename__ = "project_payment_terms"
    __table_args__ = (
        vocabulary_check("source", PAYMENT_TERMS_SOURCES, name="ck_project_payment_terms_source"),
        UniqueConstraint("project_id", name="uq_project_payment_terms_project"),
    )

    project_id: Mapped[uuid.UUID] = mapped_column(
        GUID(), ForeignKey("projects.id", ondelete="CASCADE", name="fk_project_payment_terms_project"), nullable=False
    )
    adjudicacao_pct: Mapped[Decimal] = mapped_column(PERCENT, nullable=False, default=Decimal("0"))
    entrada_obra_pct: Mapped[Decimal] = mapped_column(PERCENT, nullable=False, default=Decimal("0"))
    fim_obra_pct: Mapped[Decimal] = mapped_column(PERCENT, nullable=False, default=Decimal("0"))
    # Parcela «30 dias após a entrega da Obra» (só alguns contratos).
    pos_entrega_pct: Mapped[Decimal] = mapped_column(PERCENT, nullable=False, default=Decimal("0"), server_default="0")
    certificado_final_pct: Mapped[Decimal] = mapped_column(PERCENT, nullable=False, default=Decimal("0"))
    source: Mapped[str] = mapped_column(String(16), nullable=False, default="manual")
    # Contrato de onde vieram as % (nome do ficheiro), quando lidas de um PDF.
    file_name: Mapped[str] = mapped_column(String(255), nullable=False, default="")
    updated_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id", ondelete="SET NULL", name="fk_project_payment_terms_person"), nullable=True
    )

    def percent_of(self, milestone: str) -> Decimal:
        return getattr(self, f"{milestone}_pct")
