"""Permissão `vehicle.use` para os papéis internos (página Viaturas).

Não cria tabelas de viaturas: as reservas vivem fora do Op_PM (ver
docs/API_VEHICLES.md). O papel de colaborador externo de instalador fica de
fora de propósito. A tabela de acompanhamento regista só o que esta migração
criou, para o downgrade não apagar concessões que já existiam.

Revision ID: b4d6f8a0c2e5
Revises: a7e9c2d4f6b8
"""
from __future__ import annotations

import uuid

import app.db
import sqlalchemy as sa
from alembic import op

revision = "b4d6f8a0c2e5"
down_revision = "a7e9c2d4f6b8"
branch_labels = None
depends_on = None

_TRACKING = "vehicle_permission_provisioning"
_PERMISSION = "vehicle.use"
_DESCRIPTION = "Ver as viaturas partilhadas e gerir as próprias reservas e viagens"
# Cópia literal: uma migração não muda de comportamento quando o catálogo evolui.
_ROLES = (
    "administrador",
    "chefe_operacoes",
    "project_manager",
    "comercial",
    "financeiro",
    "suporte_operacoes",
)

_permissions = sa.table(
    "permissions",
    sa.column("id", app.db.GUID()),
    sa.column("code", sa.String(128)),
    sa.column("description", sa.String(512)),
)
_roles = sa.table("roles", sa.column("id", app.db.GUID()), sa.column("code", sa.String(64)))
_role_permissions = sa.table(
    "role_permissions",
    sa.column("id", app.db.GUID()),
    sa.column("role_id", app.db.GUID()),
    sa.column("permission_id", app.db.GUID()),
)
_tracking = sa.table(
    _TRACKING,
    sa.column("id", app.db.GUID()),
    sa.column("kind", sa.String(32)),
    sa.column("owned_row_id", app.db.GUID()),
)


def upgrade() -> None:
    bind = op.get_bind()
    op.create_table(
        _TRACKING,
        sa.Column("id", app.db.GUID(), primary_key=True),
        sa.Column("kind", sa.String(32), nullable=False),
        sa.Column("owned_row_id", app.db.GUID(), nullable=False),
    )

    def track(kind: str, row_id: uuid.UUID) -> None:
        bind.execute(_tracking.insert().values(id=uuid.uuid4(), kind=kind, owned_row_id=row_id))

    permission_id = bind.execute(
        sa.select(_permissions.c.id).where(_permissions.c.code == _PERMISSION)
    ).scalar_one_or_none()
    if permission_id is None:
        permission_id = uuid.uuid4()
        bind.execute(_permissions.insert().values(id=permission_id, code=_PERMISSION, description=_DESCRIPTION))
        track("permission", permission_id)

    granted = set(
        bind.execute(
            sa.select(_role_permissions.c.role_id).where(_role_permissions.c.permission_id == permission_id)
        ).scalars()
    )
    for role_id in bind.execute(sa.select(_roles.c.id).where(_roles.c.code.in_(_ROLES))).scalars().all():
        if role_id not in granted:
            grant_id = uuid.uuid4()
            bind.execute(
                _role_permissions.insert().values(id=grant_id, role_id=role_id, permission_id=permission_id)
            )
            track("role_permission", grant_id)


def downgrade() -> None:
    bind = op.get_bind()
    owned = bind.execute(sa.select(_tracking.c.kind, _tracking.c.owned_row_id)).all()
    for kind, row_id in owned:
        if kind == "role_permission":
            bind.execute(_role_permissions.delete().where(_role_permissions.c.id == row_id))
    for kind, row_id in owned:
        if kind != "permission":
            continue
        in_use = bind.execute(
            sa.select(_role_permissions.c.id).where(_role_permissions.c.permission_id == row_id).limit(1)
        ).first()
        if in_use is None:
            bind.execute(_permissions.delete().where(_permissions.c.id == row_id))
    op.drop_table(_TRACKING)
