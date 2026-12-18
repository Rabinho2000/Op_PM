"""Hierarchy rules independent of the HTTP client."""
from __future__ import annotations

import pytest

from app.schemas.inventory_catalog import InventoryCategoryError
from app.services.inventory_categories import (
    DuplicateInventoryCategoryError,
    UnknownInventoryCategoryError,
    create_inventory_category,
    inventory_category_path,
)


def test_category_service_supports_three_levels_and_rejects_invalid_parents(db_session):
    root = create_inventory_category(db_session, name="Generic materials", actor_person_id=None)
    child = create_inventory_category(
        db_session, name="Generic conductor", parent_name=root.name, actor_person_id=None
    )
    leaf = create_inventory_category(
        db_session, name="Generic green", parent_name=child.name, actor_person_id=None
    )
    assert inventory_category_path(db_session, leaf.name) == [root.name, child.name, leaf.name]

    with pytest.raises(InventoryCategoryError, match="3 níveis"):
        create_inventory_category(
            db_session, name="Generic fourth", parent_name=leaf.name, actor_person_id=None
        )
    with pytest.raises(UnknownInventoryCategoryError):
        create_inventory_category(
            db_session, name="Generic orphan", parent_name="Missing generic parent", actor_person_id=None
        )
    with pytest.raises(DuplicateInventoryCategoryError, match="Cobre Verde"):
        create_inventory_category(
            db_session, name=leaf.name, parent_name="Painéis", actor_person_id=None
        )
