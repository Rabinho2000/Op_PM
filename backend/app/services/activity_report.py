"""Relatório semanal/mensal: estado dos projetos, tarefas e atividade dos PMs.

Só lê dados que a app já guarda:

* projetos — mudanças de estado (`project_history.field_name='lifecycle_status'`)
  e obras que começam/acabam no período (`work_start_date`/`work_end_date`);
* tarefas — concluídas no período (`completed_at`) e abertas em atraso;
* atividade na app — alterações registadas nos históricos (projetos, dados do
  projeto, tarefas, planeamento) e movimentos de material, por pessoa;
* deslocações — marcações do planeamento com local (visita técnica,
  comissionamento, inspeção, obra, pendência) atribuídas ao PM. Os quilómetros
  são uma estimativa (linha reta × fator de estrada, ida e volta) e só aparecem
  com o ponto de partida configurado (`REPORT_BASE_LAT`/`REPORT_BASE_LON`) e o
  projeto com coordenadas.
"""
from __future__ import annotations

import dataclasses
import datetime as dt
import math
import uuid
from collections import defaultdict
from zoneinfo import ZoneInfo

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.config import Settings
from app.models.calendar import CalendarEvent, CalendarEventAudit, calendar_event_assignees
from app.models.inventory import InventoryMovement
from app.models.people import Person
from app.models.project import Project, ProjectHistory
from app.models.project_data import ProjectDataHistory
from app.models.task import STATUS_CANCELLED, STATUS_DONE, Task, TaskHistory
from app.services.planning import CALENDAR_EVENT_CATEGORIES
from app.services.project_lifecycle import LIFECYCLE_STATUS_LABELS, LIFECYCLE_STATUSES

LISBON = ZoneInfo("Europe/Lisbon")
# Marcações que implicam ir ao local da obra.
TRAVEL_CATEGORIES = ("technical_visit", "commissioning", "final_inspection", "work", "pending")
# Fator típico estrada/linha reta em Portugal continental (estimativa).
ROAD_FACTOR = 1.3
EARTH_RADIUS_KM = 6371.0


@dataclasses.dataclass(frozen=True)
class Period:
    kind: str  # week | month
    start: dt.date  # inclusive
    end: dt.date  # inclusive

    @property
    def label(self) -> str:
        if self.kind == "month":
            months = (
                "janeiro fevereiro março abril maio junho julho agosto setembro outubro novembro dezembro"
            ).split()
            return f"{months[self.start.month - 1]} de {self.start.year}"
        return f"semana de {self.start:%d/%m/%Y} a {self.end:%d/%m/%Y}"

    def bounds(self) -> tuple[dt.datetime, dt.datetime]:
        """Limites em UTC do período em hora de Lisboa ([início, fim[)."""
        start = dt.datetime.combine(self.start, dt.time.min, tzinfo=LISBON)
        end = dt.datetime.combine(self.end + dt.timedelta(days=1), dt.time.min, tzinfo=LISBON)
        return start.astimezone(dt.timezone.utc), end.astimezone(dt.timezone.utc)


def period_for(kind: str, reference: dt.date) -> Period:
    if kind == "month":
        start = reference.replace(day=1)
        next_month = (start + dt.timedelta(days=32)).replace(day=1)
        return Period("month", start, next_month - dt.timedelta(days=1))
    start = reference - dt.timedelta(days=reference.weekday())
    return Period("week", start, start + dt.timedelta(days=6))


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(math.sqrt(a))


def trip_km(settings: Settings, project: Project | None) -> float | None:
    base = settings.report_base_coordinates()
    if base is None or project is None or not project.has_coordinates:
        return None
    one_way = _haversine_km(base[0], base[1], float(project.lat), float(project.lon)) * ROAD_FACTOR  # type: ignore[arg-type]
    return round(one_way * 2, 1)


def _as_aware(value: dt.datetime) -> dt.datetime:
    return value if value.tzinfo else value.replace(tzinfo=dt.timezone.utc)


def _local_date(value: dt.datetime) -> dt.date:
    return _as_aware(value).astimezone(LISBON).date()


def report_people(db: Session) -> list[Person]:
    """Os PMs: pessoas ativas que são PM de pelo menos um projeto não apagado."""
    pm_ids = {
        row[0]
        for row in db.query(Project.pm_person_id)
        .filter(Project.pm_person_id.isnot(None), Project.deleted_at.is_(None))
        .distinct()
        .all()
    }
    if not pm_ids:
        return []
    return (
        db.query(Person)
        .filter(Person.id.in_(pm_ids), Person.is_active.is_(True))
        .order_by(Person.display_name)
        .all()
    )


def _activity(db: Session, person_ids: list[uuid.UUID], start: dt.datetime, end: dt.datetime) -> dict:
    """Contagens de alterações por pessoa e dias com atividade."""
    counts: dict[uuid.UUID, dict[str, int]] = defaultdict(
        lambda: {"projetos": 0, "dados_projeto": 0, "tarefas": 0, "planeamento": 0, "material": 0}
    )
    days: dict[uuid.UUID, set[dt.date]] = defaultdict(set)
    sources = (
        ("projetos", ProjectHistory.changed_by_person_id, ProjectHistory.changed_at),
        ("dados_projeto", ProjectDataHistory.changed_by_person_id, ProjectDataHistory.changed_at),
        ("tarefas", TaskHistory.changed_by_person_id, TaskHistory.changed_at),
        ("planeamento", CalendarEventAudit.actor_person_id, CalendarEventAudit.occurred_at),
        ("material", InventoryMovement.created_by_person_id, InventoryMovement.created_at),
    )
    for key, person_col, at_col in sources:
        rows = (
            db.query(person_col, at_col)
            .filter(person_col.in_(person_ids), at_col >= start, at_col < end)
            .all()
        )
        for person_id, at in rows:
            counts[person_id][key] += 1
            days[person_id].add(_local_date(at))
    return {pid: {"counts": counts[pid], "active_days": len(days[pid])} for pid in person_ids}


def build_report(db: Session, settings: Settings, period: Period, person_ids: list[uuid.UUID]) -> dict:
    start, end = period.bounds()
    people = {p.id: p for p in db.query(Person).filter(Person.id.in_(person_ids)).all()} if person_ids else {}
    activity = _activity(db, person_ids, start, end) if person_ids else {}
    today = dt.datetime.now(LISBON).date()

    projects = (
        db.query(Project)
        .filter(Project.deleted_at.is_(None), Project.pm_person_id.in_(person_ids))
        .all()
        if person_ids
        else []
    )
    projects_by_id = {p.id: p for p in projects}

    # Estado atual dos projetos de cada PM.
    by_status: dict[uuid.UUID, dict[str, int]] = defaultdict(lambda: {code: 0 for code, _ in LIFECYCLE_STATUSES})
    starting: dict[uuid.UUID, list[dict]] = defaultdict(list)
    finishing: dict[uuid.UUID, list[dict]] = defaultdict(list)
    for p in projects:
        assert p.pm_person_id is not None
        if p.lifecycle_status in LIFECYCLE_STATUS_LABELS:
            by_status[p.pm_person_id][p.lifecycle_status] += 1
        if p.work_start_date and period.start <= p.work_start_date <= period.end:
            starting[p.pm_person_id].append({"project_id": str(p.id), "project": p.name, "date": p.work_start_date.isoformat()})
        if p.work_end_date and period.start <= p.work_end_date <= period.end:
            finishing[p.pm_person_id].append({"project_id": str(p.id), "project": p.name, "date": p.work_end_date.isoformat()})

    # Mudanças de estado no período.
    status_changes: dict[uuid.UUID, list[dict]] = defaultdict(list)
    if projects_by_id:
        rows = (
            db.query(ProjectHistory)
            .filter(
                ProjectHistory.project_id.in_(list(projects_by_id)),
                ProjectHistory.field_name == "lifecycle_status",
                ProjectHistory.changed_at >= start,
                ProjectHistory.changed_at < end,
            )
            .order_by(ProjectHistory.changed_at)
            .all()
        )
        for h in rows:
            project = projects_by_id[h.project_id]
            assert project.pm_person_id is not None
            status_changes[project.pm_person_id].append(
                {
                    "project_id": str(project.id),
                    "project": project.name,
                    "from": LIFECYCLE_STATUS_LABELS.get(h.old_value or "", h.old_value or "—"),
                    "to": LIFECYCLE_STATUS_LABELS.get(h.new_value or "", h.new_value or "—"),
                    "date": _local_date(h.changed_at).isoformat(),
                }
            )

    # Tarefas.
    done: dict[uuid.UUID, list[dict]] = defaultdict(list)
    overdue: dict[uuid.UUID, int] = defaultdict(int)
    if person_ids:
        tasks_done = (
            db.query(Task, Project.name)
            .join(Project, Project.id == Task.project_id)
            .filter(
                Task.assigned_to_person_id.in_(person_ids),
                Task.completed_at.isnot(None),
                Task.completed_at >= start,
                Task.completed_at < end,
            )
            .order_by(Task.completed_at)
            .all()
        )
        for task, project_name in tasks_done:
            assert task.assigned_to_person_id is not None and task.completed_at is not None
            done[task.assigned_to_person_id].append(
                {"title": task.title, "project": project_name, "date": _local_date(task.completed_at).isoformat()}
            )
        overdue_rows = (
            db.query(Task.assigned_to_person_id, func.count(Task.id))
            .filter(
                Task.assigned_to_person_id.in_(person_ids),
                Task.status.notin_((STATUS_DONE, STATUS_CANCELLED)),
                Task.due_date.isnot(None),
                Task.due_date < min(period.end + dt.timedelta(days=1), today),
            )
            .group_by(Task.assigned_to_person_id)
            .all()
        )
        overdue.update({pid: count for pid, count in overdue_rows})

    # Deslocações (planeamento).
    trips: dict[uuid.UUID, list[dict]] = defaultdict(list)
    if person_ids:
        events = (
            db.query(CalendarEvent)
            .filter(
                CalendarEvent.category.in_(TRAVEL_CATEGORIES),
                CalendarEvent.status != "cancelado",
                CalendarEvent.starts_at < end,
                CalendarEvent.ends_at > start,
            )
            .order_by(CalendarEvent.starts_at)
            .all()
        )
        assignee_rows = (
            db.query(calendar_event_assignees.c.event_id, calendar_event_assignees.c.person_id)
            .filter(calendar_event_assignees.c.event_id.in_([e.id for e in events]))
            .all()
            if events
            else []
        )
        assignees: dict[uuid.UUID, set[uuid.UUID]] = defaultdict(set)
        for event_id, person_id in assignee_rows:
            assignees[event_id].add(person_id)
        wanted = set(person_ids)
        for e in events:
            who = set(assignees[e.id])
            if e.assigned_to_person_id:
                who.add(e.assigned_to_person_id)
            starts, ends = _as_aware(e.starts_at), _as_aware(e.ends_at)
            hours = round(max((ends - starts).total_seconds(), 0) / 3600, 2)
            km = trip_km(settings, e.project)
            for pid in who & wanted:
                trips[pid].append(
                    {
                        "date": _local_date(starts).isoformat(),
                        "start": starts.astimezone(LISBON).strftime("%H:%M"),
                        "end": ends.astimezone(LISBON).strftime("%H:%M"),
                        "title": e.title,
                        "category": CALENDAR_EVENT_CATEGORIES.get(e.category, ("Outro", ""))[0],
                        "project": e.project.name if e.project else None,
                        "place": e.project.address if e.project else None,
                        "hours": hours,
                        "km": km,
                    }
                )

    people_out = []
    for pid in person_ids:
        person = people.get(pid)
        if person is None:
            continue
        person_trips = trips[pid]
        km_values = [t["km"] for t in person_trips if t["km"] is not None]
        people_out.append(
            {
                "person_id": str(pid),
                "name": person.display_name,
                "activity": activity.get(pid, {"counts": {}, "active_days": 0}),
                "projects_by_status": [
                    {"status": code, "label": label, "count": by_status[pid][code]} for code, label in LIFECYCLE_STATUSES
                ],
                "works_starting": starting[pid],
                "works_finishing": finishing[pid],
                "status_changes": status_changes[pid],
                "tasks_done": done[pid],
                "tasks_overdue": overdue.get(pid, 0),
                "trips": person_trips,
                "trips_total": {
                    "count": len(person_trips),
                    "hours": round(sum(t["hours"] for t in person_trips), 1),
                    "km": round(sum(km_values), 1) if km_values else None,
                    "km_partial": bool(km_values) and len(km_values) < len(person_trips),
                },
            }
        )
    return {
        "period": {"kind": period.kind, "start": period.start.isoformat(), "end": period.end.isoformat(), "label": period.label},
        "km_configured": settings.report_base_coordinates() is not None,
        "people": people_out,
    }
