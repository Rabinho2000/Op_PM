"""Cores globais de PMs e instaladores: /api/entity-colors.

Ler: qualquer conta interna (as cores aparecem em todas as vistas); um
colaborador externo recebe só os seus instaladores. Alterar: exige
`entity_color.manage`. As preferências pessoais de interface são outra coisa
(`/api/me/appearance`) e não passam por aqui.
"""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.api.routes_people import _can_list_global_people, _filtered_people_query
from app.db import get_db
from app.models.entity_color import EntityColor
from app.models.identity import Role, User, UserRole
from app.models.installer import Installer
from app.models.people import Person
from app.models.project import Project
from app.schemas.entity_colors import EntityColorRead, EntityColorTarget, EntityColorWrite, EntityKind
from app.security.catalog import ROLE_PM
from app.security.current_user import get_auth_context
from app.security.guards import require_permission
from app.security.perm import Perm
from app.security.permissions import AuthContext, can_view_installers, is_installer_readonly_scope

router = APIRouter(prefix="/api/entity-colors", tags=["entity-colors"])

require_manage = require_permission(
    Perm.ENTITY_COLOR_MANAGE, detail="Sem permissão para definir as cores dos PMs e instaladores."
)


def _visible_person_ids(db: Session, ctx: AuthContext) -> set[uuid.UUID] | None:
    """Pessoas cujo nome a conta já vê noutros ecrãs; `None` = todas."""
    if (
        _can_list_global_people(ctx)
        or ctx.has_permission(Perm.PROJECT_VIEW_ALL_PM_STATUS)
        or ctx.has_permission(Perm.CALENDAR_VIEW_ALL_PM)
    ):
        return None
    return {row.id for row in _filtered_people_query(db, ctx).with_entities(Person.id)}


def _read(row: EntityColor, kind: EntityKind, target_id: uuid.UUID, name: str | None) -> EntityColorRead:
    return EntityColorRead(
        kind=kind, id=target_id, name=name, background=row.background, text=row.text, border=row.border
    )


@router.get("", response_model=list[EntityColorRead])
def list_entity_colors(
    db: Session = Depends(get_db), ctx: AuthContext = Depends(get_auth_context)
) -> list[EntityColorRead]:
    installers = (
        db.query(EntityColor, Installer).join(Installer, Installer.id == EntityColor.installer_id).order_by(Installer.name_key)
    )
    if is_installer_readonly_scope(ctx):
        return [
            _read(row, "installer", installer.id, installer.name)
            for row, installer in installers.filter(Installer.id.in_(ctx.active_installer_ids))
        ]
    people = db.query(EntityColor, Person).join(Person, Person.id == EntityColor.person_id).order_by(Person.display_name)
    visible = _visible_person_ids(db, ctx)
    names_installers = can_view_installers(ctx)
    return [
        _read(row, "person", person.id, person.display_name if visible is None or person.id in visible else None)
        for row, person in people
    ] + [
        _read(row, "installer", installer.id, installer.name if names_installers else None)
        for row, installer in installers
    ]


@router.get("/targets", response_model=list[EntityColorTarget])
def list_targets(
    db: Session = Depends(get_db), ctx: AuthContext = Depends(require_manage)
) -> list[EntityColorTarget]:
    """PMs (com o papel, ou responsáveis por algum projeto) e instaladores."""
    with_role = (
        select(User.person_id)
        .join(UserRole, UserRole.user_id == User.id)
        .join(Role, Role.id == UserRole.role_id)
        .where(Role.code == ROLE_PM)
    )
    with_projects = select(Project.pm_person_id).where(
        Project.pm_person_id.is_not(None), Project.deleted_at.is_(None)
    )
    people = (
        db.query(Person)
        .filter(or_(Person.id.in_(with_role), Person.id.in_(with_projects)))
        .order_by(Person.is_active.desc(), Person.display_name)
    )
    installers = db.query(Installer).order_by(Installer.is_active.desc(), Installer.name_key)
    return [
        EntityColorTarget(kind="person", id=p.id, name=p.display_name, is_active=p.is_active) for p in people
    ] + [EntityColorTarget(kind="installer", id=i.id, name=i.name, is_active=i.is_active) for i in installers]


def _row(db: Session, kind: EntityKind, target_id: uuid.UUID) -> EntityColor | None:
    column = EntityColor.person_id if kind == "person" else EntityColor.installer_id
    return db.query(EntityColor).filter(column == target_id).one_or_none()


@router.put("/{kind}/{target_id}", response_model=EntityColorRead)
def put_entity_color(
    kind: EntityKind,
    target_id: uuid.UUID,
    body: EntityColorWrite,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_manage),
) -> EntityColorRead:
    if kind == "person":
        person = db.get(Person, target_id)
        name = person.display_name if person else None
    else:
        installer = db.get(Installer, target_id)
        name = installer.name if installer else None
    if name is None:
        raise HTTPException(status_code=404, detail="PM não encontrado." if kind == "person" else "Instalador não encontrado.")
    row = _row(db, kind, target_id)
    if row is None:
        row = EntityColor(
            person_id=target_id if kind == "person" else None,
            installer_id=target_id if kind == "installer" else None,
        )
        db.add(row)
    row.background, row.text, row.border = body.background, body.text, body.border
    row.updated_by_person_id = ctx.person_id
    db.commit()
    return _read(row, kind, target_id, name)


@router.delete("/{kind}/{target_id}", status_code=204)
def reset_entity_color(
    kind: EntityKind,
    target_id: uuid.UUID,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_manage),
) -> None:
    """Volta à cor original. Sem cor definida não faz nada."""
    row = _row(db, kind, target_id)
    if row is not None:
        db.delete(row)
        db.commit()
