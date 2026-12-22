"""Custos das obras deixam de ser visíveis para o papel Comercial.

Revision ID: a4d6f8b0c2e5
Revises: f3c5e7a9b1d4

Decisão de 30/11/2026: veem os custos e o preço de venda só o Administrador,
o Chefe de Operações, o PM e o Financeiro. Retira `cost.view` ao `comercial`
nas bases já provisionadas (o catálogo já não lho dá). O downgrade devolve-a.
"""
from __future__ import annotations

import uuid
from collections.abc import Sequence

import app.db
import sqlalchemy as sa
from alembic import op

revision: str = "a4d6f8b0c2e5"
down_revision: str | Sequence[str] | None = "f3c5e7a9b1d4"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PERMISSION = "cost.view"
_ROLE = "comercial"


def _ids(bind):
    permissions = sa.table("permissions", sa.column("id", app.db.GUID()), sa.column("code", sa.String(128)))
    roles = sa.table("roles", sa.column("id", app.db.GUID()), sa.column("code", sa.String(64)))
    role_permissions = sa.table(
        "role_permissions",
        sa.column("id", app.db.GUID()),
        sa.column("role_id", app.db.GUID()),
        sa.column("permission_id", app.db.GUID()),
    )
    permission_id = bind.execute(sa.select(permissions.c.id).where(permissions.c.code == _PERMISSION)).scalar_one_or_none()
    role_id = bind.execute(sa.select(roles.c.id).where(roles.c.code == _ROLE)).scalar_one_or_none()
    return role_permissions, permission_id, role_id


def upgrade() -> None:
    bind = op.get_bind()
    role_permissions, permission_id, role_id = _ids(bind)
    if permission_id is None or role_id is None:
        return
    bind.execute(
        role_permissions.delete().where(
            role_permissions.c.role_id == role_id,
            role_permissions.c.permission_id == permission_id,
        )
    )


def downgrade() -> None:
    bind = op.get_bind()
    role_permissions, permission_id, role_id = _ids(bind)
    if permission_id is None or role_id is None:
        return
    existing = bind.execute(
        sa.select(role_permissions.c.id).where(
            role_permissions.c.role_id == role_id,
            role_permissions.c.permission_id == permission_id,
        )
    ).first()
    if existing is None:
        bind.execute(role_permissions.insert().values(id=uuid.uuid4(), role_id=role_id, permission_id=permission_id))
