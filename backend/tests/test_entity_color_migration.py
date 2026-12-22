from __future__ import annotations

from pathlib import Path

import sqlalchemy as sa

from tests.test_client_report_permissions_migration import _alembic_ok, _engine, _seed_production_like

PREVIOUS = "b4d6f8a0c2e5"
THIS = "c5e7a9b1d3f6"
CODE = "entity_color.manage"


def _granted(engine) -> list[str]:
    with engine.connect() as connection:
        return sorted(
            connection.execute(
                sa.text(
                    "SELECT r.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id "
                    "JOIN roles r ON r.id = rp.role_id WHERE p.code = :code"
                ),
                {"code": CODE},
            ).scalars()
        )


def test_upgrade_creates_the_table_and_grants_and_downgrade_undoes_it(tmp_path: Path):
    path = tmp_path / "colors.db"
    _alembic_ok(path, "upgrade", PREVIOUS)
    engine = _engine(path)
    # Papéis e catálogo como em produção, mas ainda sem a permissão nova.
    _seed_production_like(engine)
    with engine.begin() as connection:
        connection.execute(
            sa.text("DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code = :c)"),
            {"c": CODE},
        )
        connection.execute(sa.text("DELETE FROM permissions WHERE code = :c"), {"c": CODE})
    assert _granted(engine) == []

    _alembic_ok(path, "upgrade", THIS)
    assert _granted(engine) == ["administrador", "chefe_operacoes"]
    assert "entity_colors" in sa.inspect(engine).get_table_names()

    _alembic_ok(path, "downgrade", PREVIOUS)
    assert _granted(engine) == []
    assert "entity_colors" not in sa.inspect(engine).get_table_names()
    with engine.connect() as connection:
        assert connection.execute(sa.text("SELECT count(*) FROM permissions WHERE code = :c"), {"c": CODE}).scalar() == 0

    _alembic_ok(path, "upgrade", THIS)
    assert _granted(engine) == ["administrador", "chefe_operacoes"]
