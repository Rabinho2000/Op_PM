from __future__ import annotations

import importlib.util
import uuid
from pathlib import Path

import app.db
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations


BACKEND_DIR = Path(__file__).resolve().parents[1]
MIGRATION_PATH = BACKEND_DIR / "alembic" / "versions" / "a7e9c2d4f6b8_financeiro_absence_view_all.py"


def _load_migration():
    spec = importlib.util.spec_from_file_location("financeiro_absence_view_all_migration", MIGRATION_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _schema():
    metadata = sa.MetaData()
    permissions = sa.Table(
        "permissions", metadata,
        sa.Column("id", app.db.GUID(), primary_key=True),
        sa.Column("code", sa.String(128), nullable=False),
        sa.Column("description", sa.String(512), nullable=False),
    )
    roles = sa.Table(
        "roles", metadata,
        sa.Column("id", app.db.GUID(), primary_key=True),
        sa.Column("code", sa.String(64), nullable=False),
    )
    role_permissions = sa.Table(
        "role_permissions", metadata,
        sa.Column("id", app.db.GUID(), primary_key=True),
        sa.Column("role_id", app.db.GUID(), nullable=False),
        sa.Column("permission_id", app.db.GUID(), nullable=False),
    )
    return metadata, permissions, roles, role_permissions


def _run(connection, migration, direction: str):
    with Operations.context(MigrationContext.configure(connection)):
        getattr(migration, direction)()


def test_upgrade_is_idempotent_and_downgrade_removes_only_its_grant():
    engine = sa.create_engine("sqlite://")
    metadata, permissions, roles, role_permissions = _schema()
    metadata.create_all(engine)
    role_ids = {code: uuid.uuid4() for code in ("financeiro", "administrador", "chefe_operacoes")}
    permission_id = uuid.uuid4()
    admin_grant, chefe_grant = uuid.uuid4(), uuid.uuid4()
    with engine.begin() as connection:
        connection.execute(roles.insert(), [{"id": role_id, "code": code} for code, role_id in role_ids.items()])
        connection.execute(permissions.insert().values(id=permission_id, code="absence.view_all", description="pre-existing"))
        connection.execute(
            role_permissions.insert(),
            [
                {"id": admin_grant, "role_id": role_ids["administrador"], "permission_id": permission_id},
                {"id": chefe_grant, "role_id": role_ids["chefe_operacoes"], "permission_id": permission_id},
            ],
        )

    migration = _load_migration()
    with engine.begin() as connection:
        _run(connection, migration, "upgrade")
        _run(connection, migration, "upgrade")
    with engine.connect() as connection:
        grants = connection.execute(sa.select(role_permissions.c.id, role_permissions.c.role_id)).all()
        assert len(grants) == 3
        finance_grant = next(row.id for row in grants if row.role_id == role_ids["financeiro"])

    with engine.begin() as connection:
        _run(connection, migration, "downgrade")
    with engine.connect() as connection:
        assert set(connection.execute(sa.select(role_permissions.c.id)).scalars()) == {admin_grant, chefe_grant}
        assert connection.execute(sa.select(permissions.c.id)).scalars().all() == [permission_id]
        assert not sa.inspect(connection).has_table("financeiro_absence_view_all_provisioning")
    assert finance_grant not in {admin_grant, chefe_grant}
    engine.dispose()


def test_downgrade_preserves_preexisting_financeiro_grant():
    engine = sa.create_engine("sqlite://")
    metadata, permissions, roles, role_permissions = _schema()
    metadata.create_all(engine)
    role_id, permission_id, grant_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    with engine.begin() as connection:
        connection.execute(roles.insert().values(id=role_id, code="financeiro"))
        connection.execute(permissions.insert().values(id=permission_id, code="absence.view_all", description="pre-existing"))
        connection.execute(role_permissions.insert().values(id=grant_id, role_id=role_id, permission_id=permission_id))
    migration = _load_migration()
    with engine.begin() as connection:
        _run(connection, migration, "upgrade")
        _run(connection, migration, "downgrade")
    with engine.connect() as connection:
        assert connection.execute(sa.select(role_permissions.c.id)).scalars().all() == [grant_id]
        assert connection.execute(sa.select(permissions.c.id)).scalars().all() == [permission_id]
    engine.dispose()


def test_upgrade_without_financeiro_role_only_registers_permission():
    engine = sa.create_engine("sqlite://")
    metadata, permissions, _roles, role_permissions = _schema()
    metadata.create_all(engine)
    migration = _load_migration()
    with engine.begin() as connection:
        _run(connection, migration, "upgrade")
    with engine.connect() as connection:
        assert connection.execute(sa.select(permissions.c.id)).scalar_one() is not None
        assert connection.execute(sa.select(role_permissions.c.id)).first() is None
    with engine.begin() as connection:
        _run(connection, migration, "downgrade")
    with engine.connect() as connection:
        assert connection.execute(sa.select(permissions.c.id)).first() is None
    engine.dispose()


def test_upgrade_refuses_duplicate_permission_rows():
    engine = sa.create_engine("sqlite://")
    metadata, permissions, _roles, _role_permissions = _schema()
    metadata.create_all(engine)
    with engine.begin() as connection:
        connection.execute(
            permissions.insert(),
            [
                {"id": uuid.uuid4(), "code": "absence.view_all", "description": "first"},
                {"id": uuid.uuid4(), "code": "absence.view_all", "description": "second"},
            ],
        )
    migration = _load_migration()
    with engine.begin() as connection:
        try:
            _run(connection, migration, "upgrade")
        except RuntimeError as exc:
            assert "Multiple permission rows" in str(exc)
        else:
            raise AssertionError("migration accepted duplicate permission rows")
    engine.dispose()


def test_upgrade_refuses_duplicate_financeiro_grants():
    engine = sa.create_engine("sqlite://")
    metadata, permissions, roles, role_permissions = _schema()
    metadata.create_all(engine)
    role_id, permission_id = uuid.uuid4(), uuid.uuid4()
    with engine.begin() as connection:
        connection.execute(roles.insert().values(id=role_id, code="financeiro"))
        connection.execute(permissions.insert().values(id=permission_id, code="absence.view_all", description="pre-existing"))
        connection.execute(
            role_permissions.insert(),
            [
                {"id": uuid.uuid4(), "role_id": role_id, "permission_id": permission_id},
                {"id": uuid.uuid4(), "role_id": role_id, "permission_id": permission_id},
            ],
        )
    migration = _load_migration()
    with engine.begin() as connection:
        try:
            _run(connection, migration, "upgrade")
        except RuntimeError as exc:
            assert "Duplicate grant" in str(exc)
        else:
            raise AssertionError("migration accepted duplicate financeiro grants")
    engine.dispose()
