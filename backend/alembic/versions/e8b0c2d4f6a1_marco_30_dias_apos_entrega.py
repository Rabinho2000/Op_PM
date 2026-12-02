"""Marco de pagamento «30 dias após entrega» (5.º marco, opcional por contrato).

- `project_payment_milestones.milestone` aceita `pos_entrega`;
- `project_payment_terms.pos_entrega_pct` (0 nas obras sem esta parcela).

Revision ID: e8b0c2d4f6a1
Revises: d7a9b1c3e5f8
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "e8b0c2d4f6a1"
down_revision: str | Sequence[str] | None = "d7a9b1c3e5f8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OLD = "milestone IN ('adjudicacao', 'entrada_obra', 'fim_obra', 'certificado_final')"
_NEW = "milestone IN ('adjudicacao', 'entrada_obra', 'fim_obra', 'pos_entrega', 'certificado_final')"


def upgrade() -> None:
    with op.batch_alter_table("project_payment_milestones", schema=None) as batch_op:
        batch_op.drop_constraint("ck_project_payment_milestone_code", type_="check")
        batch_op.create_check_constraint("ck_project_payment_milestone_code", _NEW)
    with op.batch_alter_table("project_payment_terms", schema=None) as batch_op:
        batch_op.add_column(sa.Column("pos_entrega_pct", sa.Numeric(5, 2), nullable=False, server_default="0"))


def downgrade() -> None:
    # A % passa para Fim de Obra e os estados do marco perdem-se (não cabem na restrição antiga).
    op.execute("UPDATE project_payment_terms SET fim_obra_pct = fim_obra_pct + pos_entrega_pct")
    with op.batch_alter_table("project_payment_terms", schema=None) as batch_op:
        batch_op.drop_column("pos_entrega_pct")
    op.execute("DELETE FROM project_payment_milestones WHERE milestone = 'pos_entrega'")
    with op.batch_alter_table("project_payment_milestones", schema=None) as batch_op:
        batch_op.drop_constraint("ck_project_payment_milestone_code", type_="check")
        batch_op.create_check_constraint("ck_project_payment_milestone_code", _OLD)
