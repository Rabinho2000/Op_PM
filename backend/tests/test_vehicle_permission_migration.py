from __future__ import annotations

from pathlib import Path

import sqlalchemy as sa

from tests.test_client_report_permissions_migration import _alembic_ok, _engine, _seed_production_like

PREVIOUS = "a7e9c2d4f6b8"
THIS = "b4d6f8a0c2e5"
INTERNAL_ROLES = [
    "administrador", "chefe_operacoes", "comercial", "financeiro", "project_manager", "suporte_operacoes",
]


def _granted(engine) -> list[str]:
    with engine.connect() as connection:
        return sorted(
            connection.execute(
                sa.text(
                    "SELECT r.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id "
                    "JOIN roles r ON r.id = rp.role_id WHERE p.code = 'vehicle.use'"
                )
            ).scalars()
        )


def test_upgrade_grants_internal_roles_and_downgrade_undoes_it(tmp_path: Path):
    path = tmp_path / "vehicles.db"
    _alembic_ok(path, "upgrade", PREVIOUS)
    engine = _engine(path)
    # Papéis e catálogo como em produção, mas ainda sem a permissão nova.
    _seed_production_like(engine)
    with engine.begin() as connection:
        connection.execute(
            sa.text("DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code = :c)"),
            {"c": "vehicle.use"},
        )
        connection.execute(sa.text("DELETE FROM permissions WHERE code = :c"), {"c": "vehicle.use"})
    assert _granted(engine) == []

    _alembic_ok(path, "upgrade", THIS)
    assert _granted(engine) == INTERNAL_ROLES
    _alembic_ok(path, "downgrade", PREVIOUS)
    assert _granted(engine) == []
    with engine.connect() as connection:
        assert connection.execute(sa.text("SELECT count(*) FROM permissions WHERE code = 'vehicle.use'")).scalar() == 0
    _alembic_ok(path, "upgrade", THIS)
    assert _granted(engine) == INTERNAL_ROLES
