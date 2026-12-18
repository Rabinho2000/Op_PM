"""Endpoints de inventário central e de projeto. Toda a escrita passa por
`app/services/inventory.py` — nenhuma rota aqui manipula `InventoryMovement`
diretamente. Ver docs/INVENTORY_RULES.md para o contrato de negócio.
"""
from __future__ import annotations

import json
import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models.inventory import (
    MOVEMENT_AJUSTE,
    MOVEMENT_ENTRADA,
    MOVEMENT_TRANSITO_ENTRADA,
    MOVEMENT_TRANSITO_SAIDA,
    InventoryCatalogHistory,
    InventoryItem,
    InventoryLocation,
    InventoryMovement,
    ProjectMaterialRequirement,
)
from app.models.people import Person
from app.models.project import Project
from app.models.project_material_group import ProjectMaterialGroupStatus
from app.services.project_material_groups import GROUP_KEYS, MATERIAL_GROUPS, group_for_category
from app.schemas.inventory import (
    ProjectMaterialGroupRead,
    ProjectMaterialGroupUpdate,
    InventoryCategoryImageRead,
    InventoryItemRead,
    InventoryLocationRead,
    InventoryLocationStockRead,
    InventoryMovementCreate,
    InventoryMovementRead,
    ProjectInventoryMovementReverse,
    ProjectInventoryOperationCreate,
    ProjectInventorySummary,
    ProjectMaterialRequirementCreate,
    ProjectMaterialRequirementRead,
    ProjectMaterialRequirementUpdate,
    ProjectOnSiteRead,
)
from app.schemas.inventory_catalog import (
    InventoryCategoryError,
    InventoryCatalogHistoryRead,
    InventoryCategoryCreate,
    InventoryItemCreate,
    InventoryItemUpdate,
    InventoryLocationCreate,
    InventoryLocationUpdate,
    OpeningStockCreate,
    inventory_category_key_for_read,
    inventory_category_slug,
    normalize_inventory_category_for_read,
)
from app.security.current_user import get_auth_context
from app.security.permissions import (
    AuthContext,
    can_allocate_inventory_for_project,
    can_collect_inventory_for_project,
    can_consume_inventory_for_project,
    can_deliver_inventory_for_project,
    can_manage_material_requirements,
    can_release_inventory_for_project,
    can_reverse_inventory_movement_for_project,
)
from app.services.inventory import (
    delete_material_requirement,
    install_for_project,
    IdempotencyConflictError,
    InactiveInventoryReferenceError,
    InsufficientReservationError,
    InsufficientStockError,
    InventoryError,
    MovementAlreadyReversedError,
    adjust_stock,
    collect_from_project,
    consume_from_project,
    create_material_requirement,
    deliver_to_project,
    enter_stock,
    item_balance,
    physical_stock_by_location,
    material_requirement_status,
    on_site_balances_by_project,
    release_reservation,
    reverse_project_movement,
    reserve_for_project,
    return_to_stock,
    update_material_requirement,
)
from app.services.projects import visible_projects_query
from app.services.inventory_catalog import (
    CatalogError,
    CentralLocationInvariantError,
    DuplicateCatalogValueError,
    InactiveReferenceError,
    create_inventory_item,
    create_inventory_location,
    deactivate_inventory_item,
    deactivate_inventory_location,
    inventory_item_section_label,
    update_inventory_item_atomic,
    update_inventory_location_atomic,
)
from app.services.inventory_categories import (
    DuplicateInventoryCategoryError,
    InventoryCategoryKeyTooLongError,
    create_inventory_category,
    list_inventory_category_names,
    inventory_category_parent_and_path,
    UnknownInventoryCategoryError,
    inventory_category_path,
    inventory_category_paths,
    resolve_category_name,
)
from app.api.deps import (
    get_visible_project_or_404,
    require_inventory_catalog,
    require_inventory_view,
    visible_project_or_404,
)
from app.security.guards import require_permission
from app.security.perm import Perm

router = APIRouter(prefix="/api/inventory", tags=["inventory"])
project_router = APIRouter(prefix="/api/projects/{project_id}/inventory", tags=["inventory"])


def _item_to_read(
    db: Session,
    item: InventoryItem,
    owner: Literal["solcor", "verde_milenar"] = "solcor",
    category_paths: dict[str, list[str]] | None = None,
) -> InventoryItemRead:
    data = InventoryItemRead.model_validate(item)
    category = normalize_inventory_category_for_read(item.category)
    data.category_key = inventory_category_key_for_read(category) if category else None
    category_path = (
        category_paths.get(inventory_category_key_for_read(category), [])
        if category_paths is not None and category
        else inventory_category_path(db, category)
    )
    data.section_label = inventory_item_section_label(
        item, category_name=category_path[0] if category_path else None
    )
    data.has_photo = bool(item.photo_storage_name)
    balance = item_balance(db, item, owner)
    data.physical_stock = balance.physical_stock
    data.available_stock = balance.available_stock
    data.total_reserved = balance.total_reserved
    data.below_min_stock = balance.physical_stock < item.min_stock
    data.location_stocks = [
        InventoryLocationStockRead.model_validate(row)
        for row in physical_stock_by_location(db, item.id, owner)
    ]
    return data


def _category_paths_for_items(db: Session, items: list[InventoryItem]) -> dict[str, list[str]]:
    values = [
        category
        for item in items
        if (category := normalize_inventory_category_for_read(item.category)) is not None
    ]
    return inventory_category_paths(db, values)


def _movement_to_read(db: Session, movement: InventoryMovement) -> InventoryMovementRead:
    data = InventoryMovementRead.model_validate(movement)
    item = db.get(InventoryItem, movement.item_id)
    data.item_name = item.name if item else None
    if movement.project_id:
        project = db.get(Project, movement.project_id)
        data.project_name = project.name if project else None
    return data


def _group_for_inventory_category(category: str | None, category_paths: dict[str, list[str]]):
    normalized = normalize_inventory_category_for_read(category) if category else None
    path = category_paths.get(inventory_category_key_for_read(normalized), []) if normalized else []
    for ancestor in reversed(path):
        group = group_for_category(ancestor)
        if group is not None:
            return group
    return None


def _filter_movement_owner(query, owner: Literal["solcor", "verde_milenar"]):
    # Legacy movements without a location have no reliable owner attribution;
    # stock calculations may count them as Solcor for compatibility, but an
    # owner-scoped movement list must not leak or mislabel them.
    return query.join(
        InventoryLocation, InventoryMovement.location_id == InventoryLocation.id
    ).filter(InventoryLocation.owner == owner)


def _visible_project_ids(db: Session, ctx: AuthContext):
    return visible_projects_query(db, ctx).with_entities(Project.id).subquery()


def _filter_project_scope(query, project_column, db: Session, ctx: AuthContext):
    """Mantém stock sem projeto visível e restringe o restante ao âmbito de
    projetos efetivo. `project.view_all` inclui todos os projetos ativos,
    mas nunca projetos removidos logicamente."""
    project_ids = _visible_project_ids(db, ctx)
    return query.filter(
        or_(
            project_column.is_(None),
            project_column.in_(select(project_ids.c.id)),
        )
    )


def _filter_catalog_history_scope(query, db: Session, ctx: AuthContext):
    """Artigo de catálogo é global; histórico de localização segue o projeto
    associado à localização, incluindo a localização central sem projeto."""
    project_ids = _visible_project_ids(db, ctx)
    return query.outerjoin(
        InventoryLocation,
        and_(
            InventoryCatalogHistory.entity_type == "location",
            InventoryCatalogHistory.entity_id == InventoryLocation.id,
        ),
    ).filter(
        or_(
            InventoryCatalogHistory.entity_type == "item",
            and_(
                InventoryCatalogHistory.entity_type == "location",
                or_(
                    InventoryLocation.project_id.is_(None),
                    InventoryLocation.project_id.in_(select(project_ids.c.id)),
                ),
            ),
        )
    )


@router.get("/categories", response_model=list[str])
def inventory_categories_endpoint(
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_inventory_view),
) -> list[str]:
    return list_inventory_category_names(db)


@router.post("/categories", response_model=InventoryCategoryImageRead, status_code=201)
def create_inventory_category_endpoint(
    body: InventoryCategoryCreate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_inventory_catalog),
) -> InventoryCategoryImageRead:
    try:
        category = create_inventory_category(
            db, name=body.name, parent_name=body.parent_name, actor_person_id=ctx.person_id
        )
    except DuplicateInventoryCategoryError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except UnknownInventoryCategoryError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except InventoryCategoryKeyTooLongError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    parent_name, path = inventory_category_parent_and_path(db, category.name)
    return InventoryCategoryImageRead(
        name=category.name,
        category_key=category.normalized_key,
        slug=inventory_category_slug(category.name),
        has_custom_image=False,
        image_version=None,
        parent_name=parent_name,
        path=path,
        is_catalog=True,
    )


@router.get("/summary", response_model=list[InventoryItemRead])
def inventory_summary_endpoint(
    owner: Literal["solcor", "verde_milenar"] = Query(default="solcor"),
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_inventory_view),
) -> list[InventoryItemRead]:
    items = db.query(InventoryItem).filter(InventoryItem.is_active.is_(True)).order_by(InventoryItem.name).all()
    category_paths = _category_paths_for_items(db, items)
    return [_item_to_read(db, item, owner, category_paths) for item in items]


@router.get("/items", response_model=list[InventoryItemRead])
def list_items_endpoint(
    owner: Literal["solcor", "verde_milenar"] = Query(default="solcor"),
    category: str | None = Query(default=None),
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_inventory_view),
) -> list[InventoryItemRead]:
    items = db.query(InventoryItem).order_by(InventoryItem.name).all()
    if category is not None:
        try:
            selected = resolve_category_name(db, category)
        except InventoryCategoryError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        names = list_inventory_category_names(db)
        paths = inventory_category_paths(db, names)
        selected_key = inventory_category_key_for_read(selected)
        included_keys = {
            inventory_category_key_for_read(name)
            for name in names
            if selected_key
            in {
                inventory_category_key_for_read(part)
                for part in paths.get(inventory_category_key_for_read(name), [name])
            }
        }
        items = [
            item
            for item in items
            if item.category
            and inventory_category_key_for_read(normalize_inventory_category_for_read(item.category) or item.category)
            in included_keys
        ]
    category_paths = _category_paths_for_items(db, items)
    return [_item_to_read(db, item, owner, category_paths) for item in items]


@router.get("/locations", response_model=list[InventoryLocationRead])
def list_locations_endpoint(
    owner: Literal["solcor", "verde_milenar"] = Query(default="solcor"),
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_inventory_view),
) -> list[InventoryLocationRead]:
    query = _filter_project_scope(db.query(InventoryLocation), InventoryLocation.project_id, db, ctx)
    query = query.filter(InventoryLocation.owner == owner)
    return [InventoryLocationRead.model_validate(location) for location in query.order_by(InventoryLocation.name).all()]


@router.post("/locations", response_model=InventoryLocationRead, status_code=201)
def create_location_endpoint(
    body: InventoryLocationCreate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_inventory_catalog),
) -> InventoryLocationRead:
    try:
        location = create_inventory_location(db, data=body.model_dump(), actor_person_id=ctx.person_id)
    except (DuplicateCatalogValueError, CentralLocationInvariantError) as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except InactiveReferenceError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except CatalogError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    return InventoryLocationRead.model_validate(location)


@router.patch("/locations/{location_id}", response_model=InventoryLocationRead)
def update_location_endpoint(
    location_id: uuid.UUID,
    body: InventoryLocationUpdate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_inventory_catalog),
) -> InventoryLocationRead:
    location = db.get(InventoryLocation, location_id)
    if location is None:
        raise HTTPException(status_code=404, detail="Localização de inventário não encontrada.")
    changes = body.model_dump(exclude_unset=True)
    requested_active = changes.get("is_active")
    deactivate = requested_active is False
    if deactivate:
        changes.pop("is_active")
    try:
        location = update_inventory_location_atomic(
            db,
            location=location,
            changes=changes,
            deactivate=deactivate,
            actor_person_id=ctx.person_id,
        )
    except (DuplicateCatalogValueError, CentralLocationInvariantError) as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except InactiveReferenceError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except CatalogError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    return InventoryLocationRead.model_validate(location)


@router.post("/locations/{location_id}/deactivate", response_model=InventoryLocationRead)
def deactivate_location_endpoint(
    location_id: uuid.UUID,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_inventory_catalog),
) -> InventoryLocationRead:
    location = db.get(InventoryLocation, location_id)
    if location is None:
        raise HTTPException(status_code=404, detail="Localização de inventário não encontrada.")
    try:
        location = deactivate_inventory_location(db, location=location, actor_person_id=ctx.person_id)
    except CentralLocationInvariantError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except CatalogError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    return InventoryLocationRead.model_validate(location)


@router.post("/opening-stock", response_model=InventoryMovementRead, status_code=201)
def opening_stock_endpoint(
    body: OpeningStockCreate,
    owner: Literal["solcor", "verde_milenar"] = Query(default="solcor"),
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(
        require_permission(Perm.INVENTORY_MANAGE_CENTRAL, detail="Sem permissão para registar stock inicial.")
    ),
) -> InventoryMovementRead:
    item = db.get(InventoryItem, body.item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Artigo de inventário não encontrado.")
    if body.location_id is not None:
        location = db.get(InventoryLocation, body.location_id)
        if location is None or location.owner != owner:
            raise HTTPException(status_code=400, detail="A localização não pertence ao inventário selecionado.")
    try:
        movement = enter_stock(
            db,
            item=item,
            quantity=body.quantity,
            created_by_person_id=ctx.person_id,
            reference=body.reference,
            idempotency_key=body.idempotency_key,
            location_id=body.location_id,
            owner=owner,
        )
    except InventoryError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    return _movement_to_read(db, movement)


@router.get("/catalog-history", response_model=list[InventoryCatalogHistoryRead])
def catalog_history_endpoint(
    entity_id: uuid.UUID | None = None,
    entity_type: str | None = Query(default=None),
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_inventory_view),
) -> list[InventoryCatalogHistoryRead]:
    query = _filter_catalog_history_scope(db.query(InventoryCatalogHistory), db, ctx)
    if entity_id is not None:
        query = query.filter(InventoryCatalogHistory.entity_id == entity_id)
    if entity_type is not None:
        if entity_type not in {"item", "location"}:
            raise HTTPException(status_code=422, detail="Tipo de entidade inválido.")
        query = query.filter(InventoryCatalogHistory.entity_type == entity_type)
    entries = query.order_by(InventoryCatalogHistory.changed_at.desc()).all()
    person_ids = {entry.changed_by_person_id for entry in entries}
    person_ids.discard(None)
    people = (
        {person.id: person.display_name for person in db.query(Person).filter(Person.id.in_(person_ids)).all()}
        if person_ids
        else {}
    )
    result = []
    for entry in entries:
        try:
            changes = json.loads(entry.changes_json)
        except json.JSONDecodeError:
            changes = {}
        result.append(
            InventoryCatalogHistoryRead(
                id=entry.id,
                entity_type=entry.entity_type,
                entity_id=entry.entity_id,
                action=entry.action,
                changes=changes if isinstance(changes, dict) else {},
                changed_by_person_id=entry.changed_by_person_id,
                changed_by_person_name=people.get(entry.changed_by_person_id),
                changed_at=entry.changed_at,
            )
        )
    return result


@router.post("/items", response_model=InventoryItemRead, status_code=201)
def create_item_endpoint(
    body: InventoryItemCreate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_inventory_catalog),
) -> InventoryItemRead:
    try:
        item = create_inventory_item(db, data=body.model_dump(), actor_person_id=ctx.person_id)
    except DuplicateCatalogValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except InactiveReferenceError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except CatalogError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    return _item_to_read(db, item)


@router.patch("/items/{item_id}", response_model=InventoryItemRead)
def update_item_endpoint(
    item_id: uuid.UUID,
    body: InventoryItemUpdate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_inventory_catalog),
) -> InventoryItemRead:
    item = db.get(InventoryItem, item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Artigo de inventário não encontrado.")
    changes = body.model_dump(exclude_unset=True)
    requested_active = changes.get("is_active")
    deactivate = requested_active is False
    if deactivate:
        changes.pop("is_active")
    try:
        item = update_inventory_item_atomic(
            db,
            item=item,
            changes=changes,
            deactivate=deactivate,
            actor_person_id=ctx.person_id,
        )
    except DuplicateCatalogValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except InactiveReferenceError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except CatalogError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    return _item_to_read(db, item)


@router.post("/items/{item_id}/deactivate", response_model=InventoryItemRead)
def deactivate_item_endpoint(
    item_id: uuid.UUID,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_inventory_catalog),
) -> InventoryItemRead:
    item = db.get(InventoryItem, item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Artigo de inventário não encontrado.")
    try:
        item = deactivate_inventory_item(db, item=item, actor_person_id=ctx.person_id)
    except CatalogError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    return _item_to_read(db, item)


@router.get("/movements", response_model=list[InventoryMovementRead])
def list_movements_endpoint(
    item_id: uuid.UUID | None = None,
    project_id: uuid.UUID | None = None,
    movement_type: str | None = Query(default=None),
    owner: Literal["solcor", "verde_milenar"] = Query(default="solcor"),
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_inventory_view),
) -> list[InventoryMovementRead]:
    query = _filter_project_scope(db.query(InventoryMovement), InventoryMovement.project_id, db, ctx)
    query = _filter_movement_owner(query, owner)
    if item_id is not None:
        query = query.filter(InventoryMovement.item_id == item_id)
    if project_id is not None:
        query = query.filter(InventoryMovement.project_id == project_id)
    if movement_type is not None:
        query = query.filter(InventoryMovement.movement_type == movement_type)
    movements = query.order_by(InventoryMovement.created_at.desc()).all()
    return [_movement_to_read(db, m) for m in movements]


@router.post("/movements", response_model=InventoryMovementRead, status_code=201)
def create_central_movement_endpoint(
    body: InventoryMovementCreate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(
        require_permission(Perm.INVENTORY_MANAGE_CENTRAL, detail="Sem permissão para alterar o stock central.")
    ),
) -> InventoryMovementRead:
    item = db.get(InventoryItem, body.item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Item de inventário não encontrado.")
    if body.movement_type in {MOVEMENT_TRANSITO_ENTRADA, MOVEMENT_TRANSITO_SAIDA}:
        source = db.get(InventoryLocation, body.location_id) if body.location_id is not None else None
        destination = (
            db.get(InventoryLocation, body.destination_location_id)
            if body.destination_location_id is not None
            else None
        )
        if source is not None and destination is not None and source.owner != destination.owner:
            raise HTTPException(status_code=400, detail="Não são permitidas transferências entre inventários diferentes.")
    try:
        if body.movement_type == MOVEMENT_ENTRADA:
            movement = enter_stock(
                db,
                item=item,
                quantity=body.quantity,
                created_by_person_id=ctx.person_id,
                reference=body.reference,
                unit_cost=body.unit_cost,
                idempotency_key=body.idempotency_key,
                location_id=body.location_id,
            )
        elif body.movement_type == MOVEMENT_AJUSTE:
            movement = adjust_stock(
                db,
                item=item,
                delta=body.quantity,
                created_by_person_id=ctx.person_id,
                reference=body.reference,
                idempotency_key=body.idempotency_key,
                location_id=body.location_id,
            )
        else:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Tipo de movimento '{body.movement_type}' não é suportado aqui — use "
                    "/api/projects/{id}/inventory/reserve|consume|release."
                ),
            )
    except InsufficientStockError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except IdempotencyConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except InactiveInventoryReferenceError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except InventoryError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return _movement_to_read(db, movement)


@project_router.get("", response_model=ProjectInventorySummary)
def project_inventory_summary_endpoint(
    project_id: uuid.UUID,
    owner: Literal["solcor", "verde_milenar"] = Query(default="solcor"),
    db: Session = Depends(get_db),
    project: Project = Depends(get_visible_project_or_404),
    ctx: AuthContext = Depends(require_inventory_view),
) -> ProjectInventorySummary:

    requirements = (
        db.query(ProjectMaterialRequirement)
        .filter(ProjectMaterialRequirement.project_id == project.id)
        .all()
    )
    requirement_items = {
        item.id: item
        for item in db.query(InventoryItem)
        .filter(InventoryItem.id.in_([req.item_id for req in requirements]))
        .all()
    } if requirements else {}
    category_paths = inventory_category_paths(
        db, [item.category for item in requirement_items.values() if item.category]
    )
    requirement_reads = []
    for req in requirements:
        item = requirement_items.get(req.item_id)
        status = material_requirement_status(
            db, project_id=project.id, item=item, quantity_required=req.quantity_required, owner=owner
        )
        data = ProjectMaterialRequirementRead.model_validate(req)
        data.item_name = item.name if item else None
        data.item_unit = item.unit if item else None
        data.reserved = status.reserved
        data.consumed = status.consumed
        data.missing = status.missing
        data.available_stock_sufficient = status.available_stock_sufficient
        group = _group_for_inventory_category(item.category, category_paths) if item else None
        data.group_key = group.key if group else None
        requirement_reads.append(data)

    reservations = (
        _filter_movement_owner(
            db.query(InventoryMovement).filter(InventoryMovement.project_id == project.id), owner
        )
        .order_by(InventoryMovement.created_at.desc())
        .all()
    )
    on_site_balances = on_site_balances_by_project(db, [project.id], owner).get(project.id, {})
    items_by_id = (
        {i.id: i for i in db.query(InventoryItem).filter(InventoryItem.id.in_(list(on_site_balances))).all()}
        if on_site_balances
        else {}
    )
    on_site = [
        ProjectOnSiteRead(
            item_id=item_id,
            item_name=items_by_id[item_id].name if item_id in items_by_id else None,
            item_unit=items_by_id[item_id].unit if item_id in items_by_id else None,
            quantity=quantity,
        )
        for item_id, quantity in sorted(
            on_site_balances.items(), key=lambda kv: (items_by_id[kv[0]].name if kv[0] in items_by_id else "", str(kv[0]))
        )
    ]
    return ProjectInventorySummary(
        project_id=project.id,
        requirements=requirement_reads,
        reservations=[_movement_to_read(db, m) for m in reservations],
        on_site=on_site,
        material_groups=_material_groups(db, project.id),
    )


def _material_groups(db: Session, project_id: uuid.UUID) -> list[ProjectMaterialGroupRead]:
    not_applicable = {
        row[0]
        for row in db.query(ProjectMaterialGroupStatus.group_key)
        .filter(ProjectMaterialGroupStatus.project_id == project_id, ProjectMaterialGroupStatus.not_applicable.is_(True))
        .all()
    }
    return [
        ProjectMaterialGroupRead(
            key=g.key, label=g.label, parent=g.parent, categories=list(g.categories), not_applicable=g.key in not_applicable
        )
        for g in MATERIAL_GROUPS
    ]


@project_router.put("/groups/{group_key}", response_model=list[ProjectMaterialGroupRead])
def set_material_group_endpoint(
    project_id: uuid.UUID,
    group_key: str,
    body: ProjectMaterialGroupUpdate,
    db: Session = Depends(get_db),
    project: Project = Depends(get_visible_project_or_404),
    ctx: AuthContext = Depends(get_auth_context),
) -> list[ProjectMaterialGroupRead]:
    """Marca (ou desmarca) um grupo do material a enviar como "Não se aplica"."""
    if not can_manage_material_requirements(ctx, project):
        raise HTTPException(status_code=403, detail="Sem permissão para gerir necessidades deste projeto.")
    if group_key not in GROUP_KEYS:
        raise HTTPException(status_code=404, detail="Grupo de material desconhecido.")
    if body.not_applicable:
        requirements = db.query(ProjectMaterialRequirement).filter(ProjectMaterialRequirement.project_id == project.id).all()
        requirement_items = {
            item.id: item
            for item in db.query(InventoryItem)
            .filter(InventoryItem.id.in_([req.item_id for req in requirements]))
            .all()
        } if requirements else {}
        category_paths = inventory_category_paths(
            db, [item.category for item in requirement_items.values() if item.category]
        )
        for req in requirements:
            item = requirement_items.get(req.item_id)
            group = _group_for_inventory_category(item.category, category_paths) if item else None
            if group is not None and group.key == group_key:
                raise HTTPException(
                    status_code=400,
                    detail="Este grupo tem artigos na lista. Tire-os primeiro para marcar como não se aplica.",
                )
    status = (
        db.query(ProjectMaterialGroupStatus)
        .filter(ProjectMaterialGroupStatus.project_id == project.id, ProjectMaterialGroupStatus.group_key == group_key)
        .one_or_none()
    )
    if status is None:
        status = ProjectMaterialGroupStatus(project_id=project.id, group_key=group_key)
        db.add(status)
    status.not_applicable = body.not_applicable
    status.updated_by_person_id = ctx.person_id
    db.commit()
    return _material_groups(db, project.id)


@project_router.post("/movements/{movement_id}/reverse", response_model=InventoryMovementRead, status_code=201)
def reverse_project_movement_endpoint(
    project_id: uuid.UUID,
    movement_id: uuid.UUID,
    body: ProjectInventoryMovementReverse | None = None,
    db: Session = Depends(get_db),
    project: Project = Depends(get_visible_project_or_404),
    ctx: AuthContext = Depends(get_auth_context),
) -> InventoryMovementRead:
    if not can_reverse_inventory_movement_for_project(ctx, project):
        raise HTTPException(status_code=403, detail="Sem permissão para anular movimentos deste projeto.")
    movement = db.get(InventoryMovement, movement_id)
    if movement is None or movement.project_id != project.id:
        raise HTTPException(status_code=404, detail="Movimento não encontrado neste projeto.")
    try:
        reversal = reverse_project_movement(
            db,
            movement=movement,
            created_by_person_id=ctx.person_id,
            reason=body.reason if body is not None else "Anulação manual",
        )
    except MovementAlreadyReversedError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except InventoryError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return _movement_to_read(db, reversal)


@project_router.post("/requirements", response_model=ProjectMaterialRequirementRead, status_code=201)
def create_requirement_endpoint(
    project_id: uuid.UUID,
    body: ProjectMaterialRequirementCreate,
    owner: Literal["solcor", "verde_milenar"] = Query(default="solcor"),
    db: Session = Depends(get_db),
    project: Project = Depends(get_visible_project_or_404),
    ctx: AuthContext = Depends(get_auth_context),
) -> ProjectMaterialRequirementRead:
    if not can_manage_material_requirements(ctx, project):
        raise HTTPException(status_code=403, detail="Sem permissão para gerir necessidades deste projeto.")
    item = db.get(InventoryItem, body.item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Item de inventário não encontrado.")
    category_paths = inventory_category_paths(db, [item.category] if item.category else [])
    group = _group_for_inventory_category(item.category, category_paths)
    if group is None:
        raise HTTPException(
            status_code=400,
            detail="Este artigo não faz parte do material a enviar para obra (peças elétricas soltas vão no Quadro FV).",
        )
    try:
        requirement = create_material_requirement(
            db,
            project_id=project.id,
            item_id=item.id,
            quantity_required=body.quantity_required,
            notes=body.notes,
            created_by_person_id=ctx.person_id,
        )
    except InventoryError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    status = material_requirement_status(
        db, project_id=project.id, item=item, quantity_required=requirement.quantity_required
    )
    db.query(ProjectMaterialGroupStatus).filter(
        ProjectMaterialGroupStatus.project_id == project.id, ProjectMaterialGroupStatus.group_key == group.key
    ).update({ProjectMaterialGroupStatus.not_applicable: False})
    db.commit()
    data = ProjectMaterialRequirementRead.model_validate(requirement)
    data.item_name = item.name
    data.item_unit = item.unit
    data.group_key = group.key
    data.reserved = status.reserved
    data.consumed = status.consumed
    data.missing = status.missing
    data.available_stock_sufficient = status.available_stock_sufficient
    return data


@project_router.patch("/requirements/{requirement_id}", response_model=ProjectMaterialRequirementRead)
def update_requirement_endpoint(
    project_id: uuid.UUID,
    requirement_id: uuid.UUID,
    body: ProjectMaterialRequirementUpdate,
    db: Session = Depends(get_db),
    project: Project = Depends(get_visible_project_or_404),
    ctx: AuthContext = Depends(get_auth_context),
) -> ProjectMaterialRequirementRead:
    if not can_manage_material_requirements(ctx, project):
        raise HTTPException(status_code=403, detail="Sem permissão para gerir necessidades deste projeto.")
    requirement = db.get(ProjectMaterialRequirement, requirement_id)
    if requirement is None or requirement.project_id != project.id:
        raise HTTPException(status_code=404, detail="Necessidade de material não encontrada.")
    try:
        updated = update_material_requirement(
            db, requirement=requirement, quantity_required=body.quantity_required, notes=body.notes
        )
    except InventoryError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    item = db.get(InventoryItem, updated.item_id)
    status = material_requirement_status(
        db, project_id=project.id, item=item, quantity_required=updated.quantity_required
    )
    data = ProjectMaterialRequirementRead.model_validate(updated)
    data.item_name = item.name if item else None
    data.item_unit = item.unit if item else None
    data.reserved = status.reserved
    data.consumed = status.consumed
    data.missing = status.missing
    data.available_stock_sufficient = status.available_stock_sufficient
    return data


@project_router.delete("/requirements/{requirement_id}", status_code=204)
def delete_requirement_endpoint(
    project_id: uuid.UUID,
    requirement_id: uuid.UUID,
    db: Session = Depends(get_db),
    project: Project = Depends(get_visible_project_or_404),
    ctx: AuthContext = Depends(get_auth_context),
) -> None:
    if not can_manage_material_requirements(ctx, project):
        raise HTTPException(status_code=403, detail="Sem permissão para gerir necessidades deste projeto.")
    requirement = db.get(ProjectMaterialRequirement, requirement_id)
    if requirement is None or requirement.project_id != project.id:
        raise HTTPException(status_code=404, detail="Necessidade de material não encontrada.")
    item = db.get(InventoryItem, requirement.item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Item de inventário não encontrado.")
    try:
        delete_material_requirement(db, requirement=requirement, item=item)
    except InventoryError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


def _project_operation(
    *,
    project_id: uuid.UUID,
    body: ProjectInventoryOperationCreate,
    db: Session,
    ctx: AuthContext,
    permission_check,
    operation,
) -> InventoryMovementRead:
    project = visible_project_or_404(db, ctx, project_id)
    if not permission_check(ctx, project):
        raise HTTPException(status_code=403, detail="Sem permissão para esta operação de inventário no projeto.")
    item = db.get(InventoryItem, body.item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Item de inventário não encontrado.")
    try:
        movement = operation(
            db,
            item=item,
            project_id=project.id,
            quantity=body.quantity,
            created_by_person_id=ctx.person_id,
            reference=body.reference,
            idempotency_key=body.idempotency_key,
            owner=body.owner,
        )
    except (InsufficientStockError, InsufficientReservationError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except IdempotencyConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except InventoryError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return _movement_to_read(db, movement)


@project_router.post("/reserve", response_model=InventoryMovementRead, status_code=201)
def reserve_endpoint(
    project_id: uuid.UUID,
    body: ProjectInventoryOperationCreate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> InventoryMovementRead:
    return _project_operation(
        project_id=project_id,
        body=body,
        db=db,
        ctx=ctx,
        permission_check=can_allocate_inventory_for_project,
        operation=reserve_for_project,
    )


@project_router.post("/consume", response_model=InventoryMovementRead, status_code=201)
def consume_endpoint(
    project_id: uuid.UUID,
    body: ProjectInventoryOperationCreate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> InventoryMovementRead:
    return _project_operation(
        project_id=project_id,
        body=body,
        db=db,
        ctx=ctx,
        permission_check=can_consume_inventory_for_project,
        operation=consume_from_project,
    )


@project_router.post("/install", response_model=InventoryMovementRead, status_code=201)
def install_endpoint(
    project_id: uuid.UUID,
    body: ProjectInventoryOperationCreate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> InventoryMovementRead:
    """Reserva o que faltar e regista o consumo (ver `install_for_project`)."""
    return _project_operation(
        project_id=project_id,
        body=body,
        db=db,
        ctx=ctx,
        permission_check=lambda c, p: can_allocate_inventory_for_project(c, p)
        and can_consume_inventory_for_project(c, p),
        operation=install_for_project,
    )


@project_router.post("/release", response_model=InventoryMovementRead, status_code=201)
def release_endpoint(
    project_id: uuid.UUID,
    body: ProjectInventoryOperationCreate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> InventoryMovementRead:
    return _project_operation(
        project_id=project_id,
        body=body,
        db=db,
        ctx=ctx,
        permission_check=can_release_inventory_for_project,
        operation=release_reservation,
    )


@project_router.post("/return", response_model=InventoryMovementRead, status_code=201)
def return_endpoint(
    project_id: uuid.UUID,
    body: ProjectInventoryOperationCreate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> InventoryMovementRead:
    # Devolução usa a mesma permissão que consumo (é a operação inversa).
    return _project_operation(
        project_id=project_id,
        body=body,
        db=db,
        ctx=ctx,
        permission_check=can_consume_inventory_for_project,
        operation=return_to_stock,
    )


@project_router.post("/deliver", response_model=InventoryMovementRead, status_code=201)
def deliver_endpoint(
    project_id: uuid.UUID,
    body: ProjectInventoryOperationCreate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> InventoryMovementRead:
    """Material que passou a estar na instalação (D-064). Sem limite pela
    reserva; não altera stock central nem reserva."""
    return _project_operation(
        project_id=project_id,
        body=body,
        db=db,
        ctx=ctx,
        permission_check=can_deliver_inventory_for_project,
        operation=deliver_to_project,
    )


@project_router.post("/collect", response_model=InventoryMovementRead, status_code=201)
def collect_endpoint(
    project_id: uuid.UUID,
    body: ProjectInventoryOperationCreate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> InventoryMovementRead:
    """Material que deixou de estar na instalação (D-064). Não pode exceder o
    que está no local; não liberta a reserva."""
    return _project_operation(
        project_id=project_id,
        body=body,
        db=db,
        ctx=ctx,
        permission_check=can_collect_inventory_for_project,
        operation=collect_from_project,
    )
