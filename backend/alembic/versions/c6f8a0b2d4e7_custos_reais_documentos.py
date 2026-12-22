"""Custos reais lidos de documentos (faturas/orçamentos/proformas em PDF).

Revision ID: c6f8a0b2d4e7
Revises: b5e7f9a1c3d6

Acrescenta ao custo real o NIF do fornecedor, os valores do documento (total,
IVA, % que conta para a obra) e o nome do ficheiro, e a origem "documento".
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c6f8a0b2d4e7"
down_revision: str | Sequence[str] | None = "b5e7f9a1c3d6"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OLD_SOURCES = "source IN ('manual', 'onedrive')"
_NEW_SOURCES = "source IN ('manual', 'documento', 'onedrive')"


def upgrade() -> None:
    with op.batch_alter_table("project_actual_costs", schema=None) as batch_op:
        batch_op.add_column(sa.Column("supplier_nif", sa.String(length=32), nullable=False, server_default=""))
        batch_op.add_column(sa.Column("gross_amount", sa.Numeric(12, 2), nullable=True))
        batch_op.add_column(sa.Column("vat_amount", sa.Numeric(12, 2), nullable=True))
        batch_op.add_column(sa.Column("share_pct", sa.Numeric(5, 2), nullable=True))
        batch_op.add_column(sa.Column("file_name", sa.String(length=255), nullable=False, server_default=""))
        batch_op.drop_constraint("ck_project_actual_cost_source", type_="check")
        batch_op.create_check_constraint("ck_project_actual_cost_source", _NEW_SOURCES)


def downgrade() -> None:
    op.execute("UPDATE project_actual_costs SET source = 'manual' WHERE source = 'documento'")
    with op.batch_alter_table("project_actual_costs", schema=None) as batch_op:
        batch_op.drop_constraint("ck_project_actual_cost_source", type_="check")
        batch_op.create_check_constraint("ck_project_actual_cost_source", _OLD_SOURCES)
        batch_op.drop_column("file_name")
        batch_op.drop_column("share_pct")
        batch_op.drop_column("vat_amount")
        batch_op.drop_column("gross_amount")
        batch_op.drop_column("supplier_nif")
