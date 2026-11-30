"""Custos esperados por categoria do Financial e preço de venda por obra.

Revision ID: e2b4d6f8a0c3
Revises: d1a3c5e7f9b2
"""
from __future__ import annotations

from collections.abc import Sequence

import app.db
import sqlalchemy as sa
from alembic import op

revision: str = "e2b4d6f8a0c3"
down_revision: str | Sequence[str] | None = "d1a3c5e7f9b2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Congelado (não importar do modelo).
CATEGORIES = (
    "'1_solar_panels', '2_inverters', '3_structure', '4_labor', '5_DC_cable', "
    "'6_elec_cabinet', '7_elec_material', '8_safety', '9_certif_meter', '10_battery', "
    "'11_chargers', '12_civil_works', '13_roof', '14_taxes', '15_comission', "
    "'16_other', '19_Maintenance', '20_Transport'"
)
SOURCES = "'manual', 'financial'"


def _common() -> list:
    return [
        sa.Column("id", app.db.GUID(), nullable=False),
        sa.Column("project_id", app.db.GUID(), nullable=False),
        sa.Column("amount", sa.Numeric(12, 2), nullable=False),
        sa.Column("source", sa.String(length=16), nullable=False),
        sa.Column("updated_by_person_id", app.db.GUID(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    ]


def upgrade() -> None:
    op.create_table(
        "project_cost_estimates",
        *_common(),
        sa.Column("category", sa.String(length=32), nullable=False),
        sa.ForeignKeyConstraint(
            ["project_id"], ["projects.id"], name="fk_project_cost_estimate_project", ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["updated_by_person_id"], ["people.id"], name="fk_project_cost_estimate_person", ondelete="SET NULL"
        ),
        sa.CheckConstraint(f"category IN ({CATEGORIES})", name="ck_project_cost_estimate_category"),
        sa.CheckConstraint(f"source IN ({SOURCES})", name="ck_project_cost_estimate_source"),
        sa.UniqueConstraint("project_id", "category", name="uq_project_cost_estimate_category"),
    )
    op.create_index("ix_project_cost_estimates_project_id", "project_cost_estimates", ["project_id"])
    op.create_table(
        "project_sale_prices",
        *_common(),
        sa.ForeignKeyConstraint(
            ["project_id"], ["projects.id"], name="fk_project_sale_price_project", ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["updated_by_person_id"], ["people.id"], name="fk_project_sale_price_person", ondelete="SET NULL"
        ),
        sa.CheckConstraint(f"source IN ({SOURCES})", name="ck_project_sale_price_source"),
        sa.UniqueConstraint("project_id", name="uq_project_sale_price_project"),
    )


def downgrade() -> None:
    op.drop_table("project_sale_prices")
    op.drop_index("ix_project_cost_estimates_project_id", table_name="project_cost_estimates")
    op.drop_table("project_cost_estimates")
