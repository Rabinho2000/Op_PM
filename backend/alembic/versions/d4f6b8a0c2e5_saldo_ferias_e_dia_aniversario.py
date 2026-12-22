"""Saldo anual de férias e dia de aniversário.

- `absences.type` aceita `aniversario` (1 dos 23 dias anuais, na semana do
  aniversário; pendente de aprovação como as férias).
- Nova tabela `vacation_year_balances`: dias de direito e dias transitados por
  pessoa e ano, ajustáveis pelo Chefe de Operações (o saldo é calculado).

Revision ID: d4f6b8a0c2e5
Revises: c2e4a6b8d0f1
"""
from __future__ import annotations

from collections.abc import Sequence

import app.db
import sqlalchemy as sa
from alembic import op

revision: str = "d4f6b8a0c2e5"
down_revision: str | Sequence[str] | None = "c2e4a6b8d0f1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OLD_TYPES = "type IN ('baixa_medica', 'ferias', 'outro')"
_NEW_TYPES = "type IN ('aniversario', 'baixa_medica', 'ferias', 'outro')"


def upgrade() -> None:
    with op.batch_alter_table("absences", schema=None) as batch_op:
        batch_op.drop_constraint("ck_absences_type", type_="check")
        batch_op.create_check_constraint("ck_absences_type", _NEW_TYPES)

    op.create_table(
        "vacation_year_balances",
        sa.Column("id", app.db.GUID(), nullable=False),
        sa.Column("person_id", app.db.GUID(), nullable=False),
        sa.Column("year", sa.Integer(), nullable=False),
        sa.Column("entitled_days", sa.Integer(), nullable=False),
        sa.Column("carried_over_days", sa.Integer(), nullable=True),
        sa.Column("note", sa.Text(), nullable=False),
        sa.Column("updated_by_person_id", app.db.GUID(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.ForeignKeyConstraint(["person_id"], ["people.id"], name="fk_vacation_balance_person", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["updated_by_person_id"], ["people.id"], name="fk_vacation_balance_updated_by", ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("person_id", "year", name="uq_vacation_year_balance"),
    )
    op.create_index("ix_vacation_year_balances_person_id", "vacation_year_balances", ["person_id"])


def downgrade() -> None:
    op.drop_index("ix_vacation_year_balances_person_id", table_name="vacation_year_balances")
    op.drop_table("vacation_year_balances")
    # Os dias de aniversário passam a «outro» para caberem na restrição antiga.
    op.execute("UPDATE absences SET type = 'outro' WHERE type = 'aniversario'")
    with op.batch_alter_table("absences", schema=None) as batch_op:
        batch_op.drop_constraint("ck_absences_type", type_="check")
        batch_op.create_check_constraint("ck_absences_type", _OLD_TYPES)
