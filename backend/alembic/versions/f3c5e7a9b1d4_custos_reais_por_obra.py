"""Custos reais por obra (compras/faturas por categoria do Financial).

Revision ID: f3c5e7a9b1d4
Revises: e2b4d6f8a0c3
"""
from __future__ import annotations

from collections.abc import Sequence

import app.db
import sqlalchemy as sa
from alembic import op

revision: str = "f3c5e7a9b1d4"
down_revision: str | Sequence[str] | None = "e2b4d6f8a0c3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Congelado (não importar do modelo).
CATEGORIES = (
    "'1_solar_panels', '2_inverters', '3_structure', '4_labor', '5_DC_cable', "
    "'6_elec_cabinet', '7_elec_material', '8_safety', '9_certif_meter', '10_battery', "
    "'11_chargers', '12_civil_works', '13_roof', '14_taxes', '15_comission', "
    "'16_other', '19_Maintenance', '20_Transport'"
)


def upgrade() -> None:
    op.create_table(
        "project_actual_costs",
        sa.Column("id", app.db.GUID(), nullable=False),
        sa.Column("project_id", app.db.GUID(), nullable=False),
        sa.Column("category", sa.String(length=32), nullable=False),
        sa.Column("amount", sa.Numeric(12, 2), nullable=False),
        sa.Column("document_date", sa.Date(), nullable=True),
        sa.Column("supplier", sa.String(length=200), nullable=False),
        sa.Column("document_number", sa.String(length=100), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("source", sa.String(length=16), nullable=False),
        sa.Column("source_reference", sa.String(length=512), nullable=True),
        sa.Column("created_by_person_id", app.db.GUID(), nullable=True),
        sa.Column("updated_by_person_id", app.db.GUID(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["project_id"], ["projects.id"], name="fk_project_actual_cost_project", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["created_by_person_id"], ["people.id"], name="fk_project_actual_cost_created_by", ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["updated_by_person_id"], ["people.id"], name="fk_project_actual_cost_updated_by", ondelete="SET NULL"
        ),
        sa.CheckConstraint(f"category IN ({CATEGORIES})", name="ck_project_actual_cost_category"),
        sa.CheckConstraint("source IN ('manual', 'onedrive')", name="ck_project_actual_cost_source"),
        sa.UniqueConstraint("project_id", "source_reference", name="uq_project_actual_cost_source_ref"),
    )
    op.create_index("ix_project_actual_costs_project_id", "project_actual_costs", ["project_id"])


def downgrade() -> None:
    op.drop_index("ix_project_actual_costs_project_id", table_name="project_actual_costs")
    op.drop_table("project_actual_costs")
