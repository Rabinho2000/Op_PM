"""Fatura emitida por marco de pagamento.

Acrescenta a `project_payment_milestones` o estado «fatura emitida»
(`invoiced`, com data e autor), anterior ao pagamento recebido. Regra: um
marco recebido tem sempre a fatura emitida — por isso as linhas já marcadas
como recebidas ficam também emitidas, com a data e o autor da receção.

Revision ID: b8d2f4a6c0e3
Revises: e4c7a9b1d3f5
"""
from __future__ import annotations

from collections.abc import Sequence

import app.db
import sqlalchemy as sa
from alembic import op

revision: str = "b8d2f4a6c0e3"
down_revision: str | Sequence[str] | None = "e4c7a9b1d3f5"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "project_payment_milestones"


def upgrade() -> None:
    with op.batch_alter_table(_TABLE, schema=None) as batch_op:
        batch_op.add_column(sa.Column("invoiced", sa.Boolean(), server_default=sa.text("false"), nullable=False))
        batch_op.add_column(sa.Column("invoiced_at", sa.DateTime(timezone=True), nullable=True))
        batch_op.add_column(sa.Column("invoiced_by_person_id", app.db.GUID(), nullable=True))
        batch_op.create_foreign_key(
            "fk_project_payment_invoiced_by", "people", ["invoiced_by_person_id"], ["id"], ondelete="SET NULL"
        )

    milestones = sa.table(
        _TABLE,
        sa.column("received", sa.Boolean()),
        sa.column("invoiced", sa.Boolean()),
        sa.column("marked_at", sa.DateTime(timezone=True)),
        sa.column("invoiced_at", sa.DateTime(timezone=True)),
        sa.column("marked_by_person_id", app.db.GUID()),
        sa.column("invoiced_by_person_id", app.db.GUID()),
    )
    op.execute(
        milestones.update()
        .where(milestones.c.received.is_(True))
        .values(
            invoiced=True,
            invoiced_at=milestones.c.marked_at,
            invoiced_by_person_id=milestones.c.marked_by_person_id,
        )
    )


def downgrade() -> None:
    with op.batch_alter_table(_TABLE, schema=None) as batch_op:
        batch_op.drop_constraint("fk_project_payment_invoiced_by", type_="foreignkey")
        batch_op.drop_column("invoiced_by_person_id")
        batch_op.drop_column("invoiced_at")
        batch_op.drop_column("invoiced")
