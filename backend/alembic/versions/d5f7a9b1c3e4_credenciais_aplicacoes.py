"""Credenciais das aplicações da empresa (página "Credenciais").

Cria `app_credentials` e `app_credential_history` e as permissões
`app_credentials.view|edit|reveal`: Administrador e Chefe de Operações podem
tudo; os PMs veem a lista e podem ver as passwords (fica registado).

Revision ID: d5f7a9b1c3e4
Revises: c3d5e7f9a1b2
"""
from __future__ import annotations

import uuid
from collections.abc import Sequence

import app.db
import sqlalchemy as sa
from alembic import op

revision: str = "d5f7a9b1c3e4"
down_revision: str | Sequence[str] | None = "c3d5e7f9a1b2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PERMISSIONS = (
    ("app_credentials.view", "Ver a lista de credenciais das aplicações da empresa (sem passwords)"),
    ("app_credentials.edit", "Criar, editar e remover credenciais das aplicações da empresa"),
    ("app_credentials.reveal", "Revelar a password de uma aplicação da empresa (regista quem e quando)"),
)
_MANAGERS = ("administrador", "admin", "chefe_operacoes")
_ROLE_GRANTS = {
    "app_credentials.view": (*_MANAGERS, "project_manager"),
    "app_credentials.edit": _MANAGERS,
    "app_credentials.reveal": (*_MANAGERS, "project_manager"),
}


def _tables():
    permissions = sa.table(
        "permissions",
        sa.column("id", app.db.GUID()),
        sa.column("code", sa.String(128)),
        sa.column("description", sa.String(512)),
        sa.column("created_at", sa.DateTime(timezone=True)),
        sa.column("updated_at", sa.DateTime(timezone=True)),
    )
    roles = sa.table("roles", sa.column("id", app.db.GUID()), sa.column("code", sa.String(64)))
    role_permissions = sa.table(
        "role_permissions",
        sa.column("id", app.db.GUID()),
        sa.column("role_id", app.db.GUID()),
        sa.column("permission_id", app.db.GUID()),
        sa.column("created_at", sa.DateTime(timezone=True)),
        sa.column("updated_at", sa.DateTime(timezone=True)),
    )
    return permissions, roles, role_permissions


def upgrade() -> None:
    op.create_table(
        "app_credentials",
        sa.Column("id", app.db.GUID(), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("url", sa.String(length=500), nullable=True),
        sa.Column("username", sa.String(length=256), nullable=True),
        sa.Column("email", sa.String(length=320), nullable=True),
        sa.Column("password_encrypted", sa.Text(), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("updated_by_person_id", app.db.GUID(), nullable=True),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_by_person_id", app.db.GUID(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(["updated_by_person_id"], ["people.id"], name="fk_app_credentials_updated_by_people"),
        sa.ForeignKeyConstraint(["deleted_by_person_id"], ["people.id"], name="fk_app_credentials_deleted_by_people"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_table(
        "app_credential_history",
        sa.Column("id", app.db.GUID(), nullable=False),
        sa.Column("credential_id", app.db.GUID(), nullable=False),
        sa.Column("action", sa.String(length=32), nullable=False),
        sa.Column("detail", sa.String(length=500), nullable=True),
        sa.Column("person_id", app.db.GUID(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(
            ["credential_id"], ["app_credentials.id"], name="fk_app_credential_history_credential"
        ),
        sa.ForeignKeyConstraint(["person_id"], ["people.id"], name="fk_app_credential_history_person"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_app_credential_history_credential_id", "app_credential_history", ["credential_id"], unique=False
    )

    bind = op.get_bind()
    permissions, roles, role_permissions = _tables()
    permission_ids: dict[str, uuid.UUID] = {}
    for code, description in _PERMISSIONS:
        existing = bind.execute(sa.select(permissions.c.id).where(permissions.c.code == code)).first()
        if existing is not None:
            permission_ids[code] = existing[0]
            continue
        permission_id = uuid.uuid4()
        bind.execute(
            permissions.insert().values(
                id=permission_id, code=code, description=description,
                created_at=sa.func.now(), updated_at=sa.func.now(),
            )
        )
        permission_ids[code] = permission_id
    for code, role_codes in _ROLE_GRANTS.items():
        for role_code in role_codes:
            role_row = bind.execute(sa.select(roles.c.id).where(roles.c.code == role_code)).first()
            if role_row is None:
                continue
            exists = bind.execute(
                sa.select(role_permissions.c.id).where(
                    role_permissions.c.role_id == role_row[0],
                    role_permissions.c.permission_id == permission_ids[code],
                )
            ).first()
            if exists is None:
                bind.execute(
                    role_permissions.insert().values(
                        id=uuid.uuid4(), role_id=role_row[0], permission_id=permission_ids[code],
                        created_at=sa.func.now(), updated_at=sa.func.now(),
                    )
                )


def downgrade() -> None:
    bind = op.get_bind()
    permissions, _, role_permissions = _tables()
    codes = [code for code, _ in _PERMISSIONS]
    ids = [row[0] for row in bind.execute(sa.select(permissions.c.id).where(permissions.c.code.in_(codes))).all()]
    if ids:
        bind.execute(role_permissions.delete().where(role_permissions.c.permission_id.in_(ids)))
        bind.execute(permissions.delete().where(permissions.c.id.in_(ids)))
    op.drop_index("ix_app_credential_history_credential_id", table_name="app_credential_history")
    op.drop_table("app_credential_history")
    op.drop_table("app_credentials")
