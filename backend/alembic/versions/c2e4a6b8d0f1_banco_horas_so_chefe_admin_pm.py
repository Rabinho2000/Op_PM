"""Banco de Horas restrito a Chefe de Operações, Administrador e PMs.

Retira `time_bank.view_own` e `time_bank.log_own` aos papéis Comercial,
Financeiro, Suporte de Operações e Colaborador externo por instalador. Os
lançamentos já registados mantêm-se (só deixam de ser visíveis a essas
pessoas); Chefe e Administrador continuam a vê-los com `time_bank.view_all`.

Revision ID: c2e4a6b8d0f1
Revises: b8d2f4a6c0e3
"""
from __future__ import annotations

import uuid
from collections.abc import Sequence

import app.db
import sqlalchemy as sa
from alembic import op

revision: str = "c2e4a6b8d0f1"
down_revision: str | Sequence[str] | None = "b8d2f4a6c0e3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ROLES = ("comercial", "financeiro", "suporte_operacoes", "instalador_colaborador")
_PERMISSIONS = ("time_bank.view_own", "time_bank.log_own")


def _tables():
    permissions = sa.table("permissions", sa.column("id", app.db.GUID()), sa.column("code", sa.String(128)))
    roles = sa.table("roles", sa.column("id", app.db.GUID()), sa.column("code", sa.String(64)))
    role_permissions = sa.table(
        "role_permissions",
        sa.column("id", app.db.GUID()),
        sa.column("role_id", app.db.GUID()),
        sa.column("permission_id", app.db.GUID()),
    )
    return permissions, roles, role_permissions


def _ids(bind) -> tuple[dict[str, uuid.UUID], dict[str, uuid.UUID]]:
    permissions, roles, _ = _tables()
    role_ids = dict(bind.execute(sa.select(roles.c.code, roles.c.id).where(roles.c.code.in_(_ROLES))).all())
    permission_ids = dict(
        bind.execute(sa.select(permissions.c.code, permissions.c.id).where(permissions.c.code.in_(_PERMISSIONS))).all()
    )
    return role_ids, permission_ids


def upgrade() -> None:
    bind = op.get_bind()
    _, _, role_permissions = _tables()
    role_ids, permission_ids = _ids(bind)
    if not role_ids or not permission_ids:
        return
    bind.execute(
        role_permissions.delete().where(
            role_permissions.c.role_id.in_(list(role_ids.values())),
            role_permissions.c.permission_id.in_(list(permission_ids.values())),
        )
    )


def downgrade() -> None:
    bind = op.get_bind()
    _, _, role_permissions = _tables()
    role_ids, permission_ids = _ids(bind)
    for role_id in role_ids.values():
        for permission_id in permission_ids.values():
            exists = bind.execute(
                sa.select(role_permissions.c.id).where(
                    role_permissions.c.role_id == role_id, role_permissions.c.permission_id == permission_id
                )
            ).first()
            if exists is None:
                bind.execute(
                    role_permissions.insert().values(id=uuid.uuid4(), role_id=role_id, permission_id=permission_id)
                )
