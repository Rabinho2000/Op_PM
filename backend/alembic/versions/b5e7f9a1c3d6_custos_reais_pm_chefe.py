"""Custos reais: o PM e o Chefe de Operações também os registam.

Revision ID: b5e7f9a1c3d6
Revises: a4d6f8b0c2e5

Decisão de 30/11/2026. Separa as duas edições dos custos de uma obra:

- `cost.edit_estimate` (custo esperado, preço de venda, Excel do Financial):
  Administrador, Chefe de Operações e Financeiro (o Financeiro já o fazia);
- `cost.edit_real` (custos reais, compras/faturas): Administrador, Chefe de
  Operações, PM (nas suas obras) e Financeiro.

Acrescenta só as atribuições em falta e guarda quais criou, para o downgrade
retirar apenas essas.
"""
from __future__ import annotations

import uuid
from collections.abc import Sequence

import app.db
import sqlalchemy as sa
from alembic import op

revision: str = "b5e7f9a1c3d6"
down_revision: str | Sequence[str] | None = "a4d6f8b0c2e5"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PROVISIONING_TABLE = "cost_edit_permission_provisioning"
GRANTS: tuple[tuple[str, str], ...] = (
    ("cost.edit_estimate", "financeiro"),
    ("cost.edit_real", "chefe_operacoes"),
    ("cost.edit_real", "project_manager"),
)


def _tables():
    permissions = sa.table("permissions", sa.column("id", app.db.GUID()), sa.column("code", sa.String(128)))
    roles = sa.table("roles", sa.column("id", app.db.GUID()), sa.column("code", sa.String(64)))
    role_permissions = sa.table(
        "role_permissions",
        sa.column("id", app.db.GUID()),
        sa.column("role_id", app.db.GUID()),
        sa.column("permission_id", app.db.GUID()),
    )
    provisioning = sa.table(_PROVISIONING_TABLE, sa.column("id", app.db.GUID()), sa.column("owned_row_id", app.db.GUID()))
    return permissions, roles, role_permissions, provisioning


def upgrade() -> None:
    bind = op.get_bind()
    if not sa.inspect(bind).has_table(_PROVISIONING_TABLE):
        op.create_table(
            _PROVISIONING_TABLE,
            sa.Column("id", app.db.GUID(), nullable=False),
            sa.Column("owned_row_id", app.db.GUID(), nullable=False),
            sa.PrimaryKeyConstraint("id"),
        )
    permissions, roles, role_permissions, provisioning = _tables()
    for permission_code, role_code in GRANTS:
        permission_id = bind.execute(
            sa.select(permissions.c.id).where(permissions.c.code == permission_code)
        ).scalar_one_or_none()
        role_id = bind.execute(sa.select(roles.c.id).where(roles.c.code == role_code)).scalar_one_or_none()
        if permission_id is None or role_id is None:
            continue  # BD sem catálogo semeado: o seed trata disso.
        exists = bind.execute(
            sa.select(role_permissions.c.id).where(
                role_permissions.c.role_id == role_id, role_permissions.c.permission_id == permission_id
            )
        ).first()
        if exists is not None:
            continue
        assignment_id = uuid.uuid4()
        bind.execute(role_permissions.insert().values(id=assignment_id, role_id=role_id, permission_id=permission_id))
        bind.execute(provisioning.insert().values(id=uuid.uuid4(), owned_row_id=assignment_id))


def downgrade() -> None:
    bind = op.get_bind()
    if not sa.inspect(bind).has_table(_PROVISIONING_TABLE):
        return
    _permissions, _roles, role_permissions, provisioning = _tables()
    owned = bind.execute(sa.select(provisioning.c.owned_row_id)).scalars().all()
    for assignment_id in owned:
        bind.execute(role_permissions.delete().where(role_permissions.c.id == assignment_id))
    op.drop_table(_PROVISIONING_TABLE)
