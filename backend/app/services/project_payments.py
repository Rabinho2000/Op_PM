"""Read and record project payment milestones (invoice issued, payment received).

Invariant: a received milestone is always invoiced. Marking `received` also
marks `invoiced`; clearing `invoiced` also clears `received`.
"""
from __future__ import annotations

import datetime as dt
import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import and_, case, func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.audit.log import record_project_change
from app.models.project import Project
from app.models.project_payments import (
    PAYMENT_MILESTONES,
    PAYMENT_MILESTONE_LABELS,
    ProjectPaymentMilestone,
)
from app.schemas.project_payments import ProjectPaymentMilestoneRead
from app.security.permissions import (
    AuthContext,
    PermissionDenied,
    can_edit_project_payments,
    can_view_project,
    can_view_project_payments,
)
from app.services.projects import visible_projects_query
from app.security.perm import Perm


class ProjectPaymentsNotFound(LookupError):
    """The project is deleted or outside the caller's project scope."""


class InvalidPaymentMilestone(ValueError):
    """The path milestone is not one of the stable payment codes."""


@dataclass(frozen=True)
class PaymentSummary:
    """Per-milestone flags of one project, for list/detail DTOs."""

    received: dict[str, bool]
    invoiced: dict[str, bool]


def empty_payment_summary() -> PaymentSummary:
    return PaymentSummary(
        received={code: False for code in PAYMENT_MILESTONES},
        invoiced={code: False for code in PAYMENT_MILESTONES},
    )


def _read(row: ProjectPaymentMilestone | None, milestone: str) -> ProjectPaymentMilestoneRead:
    return ProjectPaymentMilestoneRead(
        milestone=milestone,
        label=PAYMENT_MILESTONE_LABELS[milestone],
        invoiced=bool(row.invoiced) if row is not None else False,
        invoiced_at=row.invoiced_at if row is not None else None,
        invoiced_by=row.invoiced_by_person.display_name if row is not None and row.invoiced_by_person else None,
        received=bool(row.received) if row is not None else False,
        marked_at=row.marked_at if row is not None else None,
        marked_by=row.marked_by_person.display_name if row is not None and row.marked_by_person else None,
    )


def _visible_project(db: Session, ctx: AuthContext, project_id: uuid.UUID) -> Project:
    project = visible_projects_query(db, ctx).filter(Project.id == project_id).one_or_none()
    if project is None or not can_view_project(ctx, project):
        raise ProjectPaymentsNotFound
    return project


def get_project_payment_milestones(
    db: Session, *, ctx: AuthContext, project_id: uuid.UUID
) -> list[ProjectPaymentMilestoneRead]:
    ctx.require(Perm.PAYMENT_VIEW)
    project = _visible_project(db, ctx, project_id)
    if not can_view_project_payments(ctx, project):
        raise PermissionDenied(Perm.PAYMENT_VIEW)
    rows = (
        db.query(ProjectPaymentMilestone)
        .filter(ProjectPaymentMilestone.project_id == project.id)
        .all()
    )
    by_code = {row.milestone: row for row in rows}
    return [_read(by_code.get(code), code) for code in PAYMENT_MILESTONES]


def payment_summaries_by_project(
    db: Session,
    *,
    ctx: AuthContext,
    projects: Sequence[Project],
) -> dict[uuid.UUID, PaymentSummary]:
    """Return one aggregate query for every project in a visible page."""
    ctx.require(Perm.PAYMENT_VIEW)
    visible = [project for project in projects if can_view_project_payments(ctx, project)]
    if not visible:
        return {}

    def flag(code: str, column, label: str):
        return func.max(
            case((and_(ProjectPaymentMilestone.milestone == code, column.is_(True)), 1), else_=0)
        ).label(label)

    project_ids = [project.id for project in visible]
    aggregate_columns = [
        column
        for code in PAYMENT_MILESTONES
        for column in (
            flag(code, ProjectPaymentMilestone.received, f"r_{code}"),
            flag(code, ProjectPaymentMilestone.invoiced, f"i_{code}"),
        )
    ]
    rows = (
        db.query(ProjectPaymentMilestone.project_id, *aggregate_columns)
        .filter(ProjectPaymentMilestone.project_id.in_(project_ids))
        .group_by(ProjectPaymentMilestone.project_id)
        .all()
    )
    result = {project_id: empty_payment_summary() for project_id in project_ids}
    for row in rows:
        summary = result[row.project_id]
        for code in PAYMENT_MILESTONES:
            summary.received[code] = bool(getattr(row, f"r_{code}"))
            summary.invoiced[code] = bool(getattr(row, f"i_{code}"))
    return result


def _target_state(
    previous_invoiced: bool, previous_received: bool, *, invoiced: bool | None, received: bool | None
) -> tuple[bool, bool]:
    new_invoiced = previous_invoiced if invoiced is None else invoiced
    new_received = previous_received if received is None else received
    if invoiced is False:
        new_received = False
    if new_received:
        new_invoiced = True
    return new_invoiced, new_received


def set_project_payment_milestone(
    db: Session,
    *,
    ctx: AuthContext,
    project_id: uuid.UUID,
    milestone: str,
    received: bool | None = None,
    invoiced: bool | None = None,
) -> ProjectPaymentMilestoneRead:
    # Lock the project row so all milestone updates for it are serialized on
    # databases that support row locks. SQLite treats FOR UPDATE as a no-op;
    # the unique constraint below remains the final guard there.
    # Scope and permissions are checked before taking the lock, so callers
    # outside the project scope can never block authorised writers.
    _visible_project(db, ctx, project_id)
    ctx.require(Perm.PAYMENT_EDIT)
    ctx.require(Perm.PAYMENT_VIEW)
    project = db.query(Project).filter(Project.id == project_id).with_for_update().one_or_none()
    if project is None or not can_view_project(ctx, project):
        raise ProjectPaymentsNotFound
    if not can_edit_project_payments(ctx, project):
        raise PermissionDenied(Perm.PAYMENT_EDIT)
    if milestone not in PAYMENT_MILESTONES:
        raise InvalidPaymentMilestone(milestone)
    if received is None and invoiced is None:
        raise ValueError("Nothing to change: pass invoiced and/or received.")

    row = (
        db.query(ProjectPaymentMilestone)
        .filter(
            ProjectPaymentMilestone.project_id == project.id,
            ProjectPaymentMilestone.milestone == milestone,
        )
        .populate_existing()
        .one_or_none()
    )
    prev_invoiced = bool(row.invoiced) if row is not None else False
    prev_received = bool(row.received) if row is not None else False
    new_invoiced, new_received = _target_state(prev_invoiced, prev_received, invoiced=invoiced, received=received)
    if (new_invoiced, new_received) == (prev_invoiced, prev_received):
        return _read(row, milestone)

    creating = row is None
    now = dt.datetime.now(dt.timezone.utc)
    if row is None:
        row = ProjectPaymentMilestone(project_id=project.id, milestone=milestone, received=False, invoiced=False)
        db.add(row)
    if new_invoiced != prev_invoiced:
        row.invoiced = new_invoiced
        row.invoiced_at = now
        row.invoiced_by_person_id = ctx.person_id
    if new_received != prev_received:
        row.received = new_received
        row.marked_at = now
        row.marked_by_person_id = ctx.person_id

    label = PAYMENT_MILESTONE_LABELS[milestone]
    if new_invoiced != prev_invoiced:
        record_project_change(
            db,
            project_id=project.id,
            field_name=f"payment.{milestone}.invoiced",
            old_value="true" if prev_invoiced else "false",
            new_value="true" if new_invoiced else "false",
            source="ui",
            changed_by_person_id=ctx.person_id,
            note=f"{label}: fatura emitida",
        )
    if new_received != prev_received:
        record_project_change(
            db,
            project_id=project.id,
            field_name=f"payment.{milestone}",
            old_value="true" if prev_received else "false",
            new_value="true" if new_received else "false",
            source="ui",
            changed_by_person_id=ctx.person_id,
            note=label,
        )
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        if creating:
            # Another request may have inserted the same (project, milestone)
            # after our read. Return its result when it already satisfies this
            # request; otherwise retry as an update.
            current = (
                db.query(ProjectPaymentMilestone)
                .filter(
                    ProjectPaymentMilestone.project_id == project.id,
                    ProjectPaymentMilestone.milestone == milestone,
                )
                .populate_existing()
                .one_or_none()
            )
            if current is not None:
                current_state = (bool(current.invoiced), bool(current.received))
                if _target_state(*current_state, invoiced=invoiced, received=received) == current_state:
                    return _read(current, milestone)
                return set_project_payment_milestone(
                    db,
                    ctx=ctx,
                    project_id=project_id,
                    milestone=milestone,
                    received=received,
                    invoiced=invoiced,
                )
        raise
    db.refresh(row)
    return _read(row, milestone)
