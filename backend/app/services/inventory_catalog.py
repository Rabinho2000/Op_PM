"""Regras de negócio do catálogo de inventário."""
from __future__ import annotations

import json
import uuid
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.inventory import (
    LOCATION_TYPE_CENTRAL,
    LOCATION_TYPE_PROJECT,
    InventoryCatalogHistory,
    InventoryItem,
    InventoryItemDocument,
    InventoryLocation,
    InventoryMovement,
    INVENTORY_OWNER_SOLCOR,
    INVENTORY_OWNER_VERDE_MILENAR,
    INVENTORY_OWNERS,
    MaterialRequestItem,
    ProjectMaterialRequirement,
)
from app.models.document import Document
from app.models.project import Project
from app.models.supplier import Supplier
from app.schemas.inventory_catalog import (
    LEGACY_INVENTORY_CATEGORY_ALIASES,
    InventoryCategoryError,
    inventory_category_key_for_read,
    normalize_inventory_category,
    normalize_inventory_category_for_read,
)
from app.services.inventory_categories import resolve_inventory_category
from app.services.inventory import physical_stock_by_location


def inventory_item_section_label(item: InventoryItem, *, category_name: str | None = None) -> str:
    """Etiqueta canónica da subsecção, calculada a partir dos dados do artigo."""
    category = normalize_inventory_category_for_read(category_name if category_name is not None else item.category)
    subcategory = (item.subcategory or "").strip()
    manufacturer = (item.manufacturer or "").strip()
    model = (item.model or "").strip()

    if category in {"Cabos DC", "Cabos AC"}:
        if item.cross_section_mm2 is not None:
            value = format(Decimal(item.cross_section_mm2).normalize(), "f")
            return f"{value} mm²"
        return subcategory or "Sem secção"
    if category in {"Inversores", "Baterias"}:
        return manufacturer or subcategory or "Sem marca"
    if category == "Painéis":
        label = " ".join(value for value in (manufacturer, model) if value)
        return label or subcategory or "Sem marca"
    return subcategory or "Geral"


class CatalogError(ValueError):
    pass


class DuplicateCatalogValueError(CatalogError):
    pass


class InventoryItemHasHistoryError(CatalogError):
    pass


class InactiveReferenceError(CatalogError):
    pass


class CentralLocationInvariantError(CatalogError):
    pass


def _raise_catalog_integrity_error(
    exc: IntegrityError, *, location: bool = False, central: bool = False
) -> None:
    message = str(exc.orig).lower()
    if central and (
        "uq_inventory_locations_one_active_central" in message
        or "inventory_locations.location_type" in message
        or "inventory_locations.owner" in message
    ):
        raise CentralLocationInvariantError("Só pode existir uma localização central ativa.") from exc
    if "unique" in message or "uq_inventory" in message:
        if location:
            raise DuplicateCatalogValueError("Já existe uma localização com este código.") from exc
        raise DuplicateCatalogValueError("Já existe um artigo com este SKU.") from exc
    raise CatalogError("Não foi possível guardar o catálogo de inventário.") from exc


def _history(
    db: Session,
    *,
    entity_type: str,
    entity_id: uuid.UUID,
    action: str,
    changes: dict[str, object],
    actor_person_id: uuid.UUID | None,
) -> None:
    def _json_value(value: object) -> object:
        if isinstance(value, (Decimal, uuid.UUID)):
            return str(value)
        if isinstance(value, dict):
            return {str(key): _json_value(nested) for key, nested in value.items()}
        if isinstance(value, (list, tuple)):
            return [_json_value(nested) for nested in value]
        return value

    serializable = {key: _json_value(value) for key, value in changes.items()}
    db.add(
        InventoryCatalogHistory(
            entity_type=entity_type,
            entity_id=entity_id,
            action=action,
            changes_json=json.dumps(serializable, ensure_ascii=False, sort_keys=True),
            changed_by_person_id=actor_person_id,
        )
    )


def _validate_supplier(db: Session, supplier_id: uuid.UUID | None) -> None:
    if supplier_id is None:
        return
    supplier = db.get(Supplier, supplier_id)
    if supplier is None or not supplier.is_active:
        raise InactiveReferenceError("O fornecedor indicado não existe ou está inativo.")


def _find_item_by_sku(db: Session, sku: str, *, exclude_id: uuid.UUID | None = None) -> InventoryItem | None:
    query = db.query(InventoryItem).filter(func.lower(InventoryItem.sku) == sku.lower())
    if exclude_id is not None:
        query = query.filter(InventoryItem.id != exclude_id)
    return query.one_or_none()


def create_inventory_item(
    db: Session,
    *,
    data: dict[str, object],
    actor_person_id: uuid.UUID | None,
) -> InventoryItem:
    try:
        data = {**data, "category": resolve_inventory_category(db, data.get("category"))}
    except InventoryCategoryError as exc:
        raise CatalogError(str(exc)) from exc
    sku = str(data["sku"])
    if _find_item_by_sku(db, sku) is not None:
        raise DuplicateCatalogValueError("Já existe um artigo com este SKU.")
    _validate_supplier(db, data.get("preferred_supplier_id"))  # type: ignore[arg-type]
    item = InventoryItem(**data)
    try:
        db.add(item)
        db.flush()
        _history(
            db,
            entity_type="item",
            entity_id=item.id,
            action="create",
            changes=data,
            actor_person_id=actor_person_id,
        )
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        _raise_catalog_integrity_error(exc)
    db.refresh(item)
    return item


def update_inventory_item(
    db: Session,
    *,
    item: InventoryItem,
    changes: dict[str, object],
    actor_person_id: uuid.UUID | None,
) -> InventoryItem:
    return update_inventory_item_atomic(
        db,
        item=item,
        changes=changes,
        deactivate=False,
        actor_person_id=actor_person_id,
    )


def deactivate_inventory_item(
    db: Session,
    *,
    item: InventoryItem,
    actor_person_id: uuid.UUID | None,
) -> InventoryItem:
    return update_inventory_item_atomic(
        db,
        item=item,
        changes={},
        deactivate=True,
        actor_person_id=actor_person_id,
    )


ITEM_HAS_HISTORY_MESSAGE = "Este artigo já tem histórico; desativa-o em vez de o apagar."


def delete_inventory_item(
    db: Session,
    *,
    item: InventoryItem,
    actor_person_id: uuid.UUID | None,
) -> tuple[str | None, list[str]]:
    """Apaga apenas artigos sem histórico nem referências permanentes.

    Os nomes dos ficheiros são devolvidos à rota para remoção depois do commit.
    A linha de auditoria é gravada na mesma transação e não tem FK para o item.
    """
    locked_item = db.execute(
        select(InventoryItem).where(InventoryItem.id == item.id).with_for_update()
    ).scalar_one_or_none()
    if locked_item is None:
        raise CatalogError("O artigo de inventário não existe.")
    item = locked_item

    has_movement = db.query(InventoryMovement.id).filter(InventoryMovement.item_id == item.id).first() is not None
    has_request_item = (
        db.query(MaterialRequestItem.id).filter(MaterialRequestItem.item_id == item.id).first() is not None
    )
    has_requirement = (
        db.query(ProjectMaterialRequirement.id)
        .filter(ProjectMaterialRequirement.item_id == item.id)
        .first()
        is not None
    )
    has_document_reference = (
        db.query(Document.id).filter(Document.material_item_id == item.id).first() is not None
    )
    has_stock = any(
        row["physical_stock"] != 0
        for owner in (INVENTORY_OWNER_SOLCOR, INVENTORY_OWNER_VERDE_MILENAR)
        for row in physical_stock_by_location(db, item.id, owner)
    )
    if has_movement or has_request_item or has_requirement or has_document_reference or has_stock:
        raise InventoryItemHasHistoryError(ITEM_HAS_HISTORY_MESSAGE)

    documents = db.query(InventoryItemDocument).filter(InventoryItemDocument.item_id == item.id).all()
    document_names = [document.stored_name for document in documents]
    photo_name = item.photo_storage_name
    try:
        _history(
            db,
            entity_type="item",
            entity_id=item.id,
            action="delete",
            changes={"sku": item.sku, "name": item.name},
            actor_person_id=actor_person_id,
        )
        for document in documents:
            db.delete(document)
        db.flush()
        db.delete(item)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        # Also protect references added concurrently or by a future model.
        raise InventoryItemHasHistoryError(ITEM_HAS_HISTORY_MESSAGE) from exc
    return photo_name, document_names


def _resolve_category_change(db: Session, item: InventoryItem, requested: object) -> object:
    """Categoria a gravar num PATCH.

    Reenviar o valor já gravado é sempre aceite (um formulário que reenvia uma
    categoria histórica desconhecida ou demasiado longa edita os outros campos
    sem a alterar); os aliases legados reenviados são promovidos ao nome
    canónico. Qualquer outra categoria tem de existir no vocabulário.
    """
    if requested == item.category and isinstance(requested, str):
        is_alias = inventory_category_key_for_read(requested) in {
            inventory_category_key_for_read(alias) for alias in LEGACY_INVENTORY_CATEGORY_ALIASES
        }
        return normalize_inventory_category(requested) if is_alias else requested
    try:
        return resolve_inventory_category(db, requested)
    except InventoryCategoryError as exc:
        raise CatalogError(str(exc)) from exc


def update_inventory_item_atomic(
    db: Session,
    *,
    item: InventoryItem,
    changes: dict[str, object],
    deactivate: bool,
    actor_person_id: uuid.UUID | None,
) -> InventoryItem:
    """Apply an edit and optional deactivation in one transaction."""
    locked_item = db.execute(
        select(InventoryItem).where(InventoryItem.id == item.id).with_for_update()
    ).scalar_one_or_none()
    if locked_item is None:
        raise CatalogError("O artigo de inventário não existe.")
    db.refresh(locked_item)
    item = locked_item
    if "category" in changes:
        changes = {**changes, "category": _resolve_category_change(db, item, changes["category"])}
    if "sku" in changes:
        sku = str(changes["sku"])
        if _find_item_by_sku(db, sku, exclude_id=item.id) is not None:
            raise DuplicateCatalogValueError("Já existe um artigo com este SKU.")
    if "preferred_supplier_id" in changes:
        _validate_supplier(db, changes["preferred_supplier_id"])  # type: ignore[arg-type]

    edit_changes: dict[str, object] = {}
    for field_name, new_value in changes.items():
        old_value = getattr(item, field_name)
        if old_value != new_value:
            edit_changes[field_name] = {"old": old_value, "new": new_value}
            setattr(item, field_name, new_value)

    deactivate_changes: dict[str, object] = {}
    if deactivate and item.is_active:
        deactivate_changes = {"is_active": {"old": True, "new": False}}
        item.is_active = False

    try:
        if edit_changes or deactivate_changes:
            db.flush()
            if edit_changes:
                _history(
                    db,
                    entity_type="item",
                    entity_id=item.id,
                    action="edit",
                    changes=edit_changes,
                    actor_person_id=actor_person_id,
                )
            if deactivate_changes:
                _history(
                    db,
                    entity_type="item",
                    entity_id=item.id,
                    action="deactivate",
                    changes=deactivate_changes,
                    actor_person_id=actor_person_id,
                )
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        _raise_catalog_integrity_error(exc)
    db.refresh(item)
    return item


def _find_location_by_code(
    db: Session, code: str, *, exclude_id: uuid.UUID | None = None
) -> InventoryLocation | None:
    query = db.query(InventoryLocation).filter(func.lower(InventoryLocation.code) == code.lower())
    if exclude_id is not None:
        query = query.filter(InventoryLocation.id != exclude_id)
    return query.one_or_none()


def _active_central_locations(db: Session, owner: str = INVENTORY_OWNER_SOLCOR) -> list[InventoryLocation]:
    return (
        db.query(InventoryLocation)
        .filter(
            InventoryLocation.location_type == LOCATION_TYPE_CENTRAL,
            InventoryLocation.owner == owner,
            InventoryLocation.is_active.is_(True),
        )
        .all()
    )


def _validate_location_reference(
    db: Session, *, location_type: str, project_id: uuid.UUID | None
) -> None:
    if location_type == LOCATION_TYPE_PROJECT:
        if project_id is None:
            raise CatalogError("Uma localização de projeto tem de indicar o projeto.")
        project = db.get(Project, project_id)
        if project is None or not project.is_active:
            raise InactiveReferenceError("O projeto indicado não existe ou está inativo.")
    elif project_id is not None:
        raise CatalogError("Só uma localização de projeto pode indicar um projeto.")


def _validate_exactly_one_active_central(db: Session, *, proposed_active_central_count: int) -> None:
    if proposed_active_central_count != 1:
        raise CentralLocationInvariantError("Tem de existir exatamente uma localização central ativa.")


def create_inventory_location(
    db: Session,
    *,
    data: dict[str, object],
    actor_person_id: uuid.UUID | None,
) -> InventoryLocation:
    code = str(data["code"])
    if _find_location_by_code(db, code) is not None:
        raise DuplicateCatalogValueError("Já existe uma localização com este código.")
    location_type = str(data["location_type"])
    owner = str(data.get("owner", INVENTORY_OWNER_SOLCOR))
    if owner not in INVENTORY_OWNERS:
        raise CatalogError("Proprietário de inventário inválido.")
    data = {**data, "owner": owner}
    project_id = data.get("project_id")  # type: ignore[assignment]
    _validate_location_reference(db, location_type=location_type, project_id=project_id)  # type: ignore[arg-type]
    active_central_count = len(_active_central_locations(db, owner))
    if location_type == LOCATION_TYPE_CENTRAL:
        if active_central_count != 0:
            raise CentralLocationInvariantError("Só pode existir uma localização central ativa.")
    elif active_central_count != 1:
        raise CentralLocationInvariantError("Crie primeiro uma localização central ativa.")
    location = InventoryLocation(**data)
    try:
        db.add(location)
        db.flush()
        _history(
            db,
            entity_type="location",
            entity_id=location.id,
            action="create",
            changes={**data, "is_active": True},
            actor_person_id=actor_person_id,
        )
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        _raise_catalog_integrity_error(
            exc,
            location=True,
            central=location_type == LOCATION_TYPE_CENTRAL,
        )
    db.refresh(location)
    return location


def update_inventory_location(
    db: Session,
    *,
    location: InventoryLocation,
    changes: dict[str, object],
    actor_person_id: uuid.UUID | None,
) -> InventoryLocation:
    return update_inventory_location_atomic(
        db,
        location=location,
        changes=changes,
        deactivate=False,
        actor_person_id=actor_person_id,
    )


def update_inventory_location_atomic(
    db: Session,
    *,
    location: InventoryLocation,
    changes: dict[str, object],
    deactivate: bool,
    actor_person_id: uuid.UUID | None,
) -> InventoryLocation:
    """Apply a location edit and optional deactivation in one commit."""
    locked_location = db.execute(
        select(InventoryLocation).where(InventoryLocation.id == location.id).with_for_update()
    ).scalar_one_or_none()
    if locked_location is None:
        raise CatalogError("A localização de inventário não existe.")
    db.refresh(locked_location)
    location = locked_location
    if "code" in changes:
        code = str(changes["code"])
        if _find_location_by_code(db, code, exclude_id=location.id) is not None:
            raise DuplicateCatalogValueError("Já existe uma localização com este código.")

    location_type = str(changes.get("location_type", location.location_type))
    owner = str(changes.get("owner", location.owner))
    if owner not in INVENTORY_OWNERS:
        raise CatalogError("Proprietário de inventário inválido.")
    if location.location_type == LOCATION_TYPE_CENTRAL and owner != location.owner:
        raise CatalogError("O proprietário da localização central não pode ser alterado.")
    project_id = changes.get("project_id", location.project_id)  # type: ignore[assignment]
    requested_active = changes.get("is_active", location.is_active)
    final_active = bool(requested_active) and not deactivate
    _validate_location_reference(db, location_type=location_type, project_id=project_id)  # type: ignore[arg-type]

    active_centrals = _active_central_locations(db, owner)
    proposed_active_central_count = len(active_centrals)
    if location.id in {current.id for current in active_centrals}:
        proposed_active_central_count -= 1
    if final_active and location_type == LOCATION_TYPE_CENTRAL:
        proposed_active_central_count += 1
    _validate_exactly_one_active_central(db, proposed_active_central_count=proposed_active_central_count)

    edit_changes: dict[str, object] = {}
    for field_name, new_value in changes.items():
        old_value = getattr(location, field_name)
        if old_value != new_value:
            edit_changes[field_name] = {"old": old_value, "new": new_value}
            setattr(location, field_name, new_value)

    deactivate_changes: dict[str, object] = {}
    if deactivate and location.is_active:
        deactivate_changes = {"is_active": {"old": True, "new": False}}
        location.is_active = False

    try:
        if edit_changes or deactivate_changes:
            db.flush()
            if edit_changes:
                _history(
                    db,
                    entity_type="location",
                    entity_id=location.id,
                    action="edit",
                    changes=edit_changes,
                    actor_person_id=actor_person_id,
                )
            if deactivate_changes:
                _history(
                    db,
                    entity_type="location",
                    entity_id=location.id,
                    action="deactivate",
                    changes=deactivate_changes,
                    actor_person_id=actor_person_id,
                )
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        _raise_catalog_integrity_error(
            exc,
            location=True,
            central=final_active and location_type == LOCATION_TYPE_CENTRAL,
        )
    db.refresh(location)
    return location


def deactivate_inventory_location(
    db: Session,
    *,
    location: InventoryLocation,
    actor_person_id: uuid.UUID | None,
) -> InventoryLocation:
    return update_inventory_location_atomic(
        db,
        location=location,
        changes={},
        deactivate=True,
        actor_person_id=actor_person_id,
    )
