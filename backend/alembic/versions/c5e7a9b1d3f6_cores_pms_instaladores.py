"""Cores globais de PMs e instaladores: tabela `entity_colors` e permissão
`entity_color.manage` (Administrador e Chefe de Operações).

A tabela de acompanhamento regista só o que esta migração criou, para o
downgrade não apagar concessões que já existiam. Sem linhas em
`entity_colors`, a interface fica exatamente como antes.

Revision ID: c5e7a9b1d3f6
Revises: b4d6f8a0c2e5
"""
from __future__ import annotations

import uuid

import app.db
import sqlalchemy as sa
from alembic import op

revision = "c5e7a9b1d3f6"
down_revision = "b4d6f8a0c2e5"
branch_labels = None
depends_on = None

_TRACKING = "entity_color_permission_provisioning"
_PERMISSION = "entity_color.manage"
_DESCRIPTION = "Definir as cores globais dos PMs e dos instaladores (iguais para toda a gente)"
# Cópia literal: uma migração não muda de comportamento quando o catálogo evolui.
_ROLES = ("administrador", "chefe_operacoes")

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
    op.create_table(
        "entity_colors",
        sa.Column("id", app.db.GUID(), nullable=False),
        sa.Column("person_id", app.db.GUID(), nullable=True),
        sa.Column("installer_id", app.db.GUID(), nullable=True),
        sa.Column("background", sa.String(7), nullable=False),
        sa.Column("text", sa.String(7), nullable=True),
        sa.Column("border", sa.String(7), nullable=True),
        sa.Column("updated_by_person_id", app.db.GUID(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint(
            "(person_id IS NULL AND installer_id IS NOT NULL) OR (person_id IS NOT NULL AND installer_id IS NULL)",
            name="ck_entity_colors_one_target",
        ),
        sa.ForeignKeyConstraint(["person_id"], ["people.id"], name="fk_entity_colors_person", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["installer_id"], ["installers.id"], name="fk_entity_colors_installer", ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["updated_by_person_id"], ["people.id"], name="fk_entity_colors_updated_by", ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("person_id", name="uq_entity_colors_person"),
        sa.UniqueConstraint("installer_id", name="uq_entity_colors_installer"),
    )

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
            bind.execute(_role_permissions.insert().values(id=grant_id, role_id=role_id, permission_id=permission_id))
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
    op.drop_table("entity_colors")
