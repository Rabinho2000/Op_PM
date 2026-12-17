"""Metas e indicadores — página única "Metas e indicadores" (nunca duas
áreas separadas de menu). Todo o cálculo aqui, nunca no frontend a partir
de listas completas (mesma regra já aplicada ao dashboard, D-041).

Para metas históricas dependentes de datas e para os indicadores anuais
(`yearly`) de instalações e kWp, uma instalação usa a primeira data disponível
por esta ordem: data de ligação UPAC válida para projetos construídos,
entregues ou certificados; tarefa de comissionamento concluída; ou etapa
Comissionamento do Processo concluída com datas explícitas. Datas inferidas
sem timestamp nunca são usadas; projetos concluídos sem qualquer destas datas
são expostos separadamente no resumo.

No estado derivado do portefólio, `compute_project_task_summary` também
classifica como `concluido` os projetos com `lifecycle_status` igual a
`entregue_cliente` ou `certificado_final`, mesmo com a checklist incompleta,
conforme D-085. Um estado concluído sem uma das datas de conclusão suportadas
continua sem ser atribuído a qualquer ano; o estado, por si só, não cria uma
data histórica.
"""
from __future__ import annotations

import dataclasses
import datetime as dt
import uuid
from decimal import Decimal

from sqlalchemy import false, select
from sqlalchemy.orm import Session, joinedload

from app.models.performance import GOAL_METRICS, PERIOD_TYPES, GoalPeriod, GoalPeriodHistory
from app.models.project import Project, ProjectStageProgress, ProjectSubtaskProgress
from app.models.project_data import ProjectLicensingData
from app.models.task import STATUS_DONE, TASK_TYPE_COMISSIONAMENTO, Task
from app.models.workflow import WorkflowStage, WorkflowSubtask
from app.security.permissions import AuthContext
from app.services.projects import visible_projects_query
from app.services.tasks import visible_tasks_query
from app.services.project_lifecycle import COMPLETED_LIFECYCLE_STATUSES
from app.utils.timezones import LISBON_TZ, today_lisbon
from app.security.perm import Perm

ZERO = Decimal("0")


class PerformanceError(ValueError):
    pass


def period_bounds(
    *, period_type: str, year: int, quarter: int | None, semester: int | None, month: int | None
) -> tuple[dt.date, dt.date]:
    if period_type == "year":
        return dt.date(year, 1, 1), dt.date(year, 12, 31)
    if period_type == "semester":
        if semester not in (1, 2):
            raise PerformanceError("Semestre tem de ser 1 ou 2.")
        start_month = 1 if semester == 1 else 7
        end_month = 6 if semester == 1 else 12
        return dt.date(year, start_month, 1), _last_day_of_month(year, end_month)
    if period_type == "quarter":
        if quarter not in (1, 2, 3, 4):
            raise PerformanceError("Trimestre tem de ser 1 a 4.")
        start_month = (quarter - 1) * 3 + 1
        end_month = start_month + 2
        return dt.date(year, start_month, 1), _last_day_of_month(year, end_month)
    if period_type == "month":
        if month is None or not (1 <= month <= 12):
            raise PerformanceError("Mês tem de estar entre 1 e 12.")
        return dt.date(year, month, 1), _last_day_of_month(year, month)
    raise PerformanceError(f"Tipo de período inválido: {period_type!r}")


def _last_day_of_month(year: int, month: int) -> dt.date:
    if month == 12:
        return dt.date(year, 12, 31)
    return dt.date(year, month + 1, 1) - dt.timedelta(days=1)


COMMISSIONING_LIFECYCLE_STATUSES = COMPLETED_LIFECYCLE_STATUSES | {"construido"}
COMMISSIONING_STAGE_TITLE = "comissionamento"


def _commissioning_stages(db: Session) -> list[WorkflowStage]:
    """Etapas de Comissionamento do processo, pelo título da etapa.

    O código (`etapa-NN`) é só a posição no catálogo e não identifica o
    passo: no catálogo sintético `etapa-16` é outra etapa. Por isso a etapa
    é escolhida pelo título, nunca apenas pelo código."""
    return [
        stage
        for stage in db.query(WorkflowStage).all()
        if (stage.title or "").strip().casefold() == COMMISSIONING_STAGE_TITLE
    ]


def _completed_project_dates(
    db: Session, *, pm_person_id: uuid.UUID | None
) -> dict[uuid.UUID, tuple[dt.date, Project]]:
    """Uma data por instalação, respeitando a precedência das fontes datadas."""
    project_query = db.query(Project).filter(Project.deleted_at.is_(None))
    if pm_person_id is not None:
        project_query = project_query.filter(Project.pm_person_id == pm_person_id)
    projects = project_query.all()
    by_id = {project.id: project for project in projects}
    dates: dict[uuid.UUID, tuple[dt.date, Project]] = {}

    # 1. A data de ligação é a data efetiva de construção no ClickUp.
    for project in projects:
        if project.lifecycle_status not in COMMISSIONING_LIFECYCLE_STATUSES:
            continue
        raw_date = project.upac_connection_date_raw
        if not isinstance(raw_date, str) or not raw_date.strip():
            continue
        try:
            day = dt.date.fromisoformat(raw_date.strip())
        except ValueError:
            continue
        dates[project.id] = (day, project)

    # 2. Compatibilidade com tarefas explícitas. Várias tarefas no mesmo
    # projeto produzem uma única instalação, na data da PRIMEIRA conclusão
    # (a instalação ficou construída nesse dia; repetições não a movem).
    task_rows = (
        db.query(Task)
        .filter(
            Task.project_id.in_(by_id) if by_id else false(),
            Task.task_type == TASK_TYPE_COMISSIONAMENTO,
            Task.status == STATUS_DONE,
            Task.completed_at.isnot(None),
        )
        .all()
    )
    for task in task_rows:
        if task.project_id in dates:
            continue
        day = _lisbon_date(task.completed_at)
        current = dates.get(task.project_id)
        if current is None or day < current[0]:
            dates[task.project_id] = (day, by_id[task.project_id])

    # 3. Processo: todas as subtarefas têm de estar marcadas e datadas.
    # Sem subtarefas no catálogo, usa-se o checkpoint de contacto da etapa.
    # Se houver mais de uma etapa "Comissionamento" completa, conta a primeira
    # conclusão — o resultado não depende da ordem das etapas.
    process_dates: dict[uuid.UUID, dt.date] = {}

    def _offer(project_id: uuid.UUID, day: dt.date) -> None:
        if project_id in dates:
            return
        current = process_dates.get(project_id)
        if current is None or day < current:
            process_dates[project_id] = day

    for stage in _commissioning_stages(db):
        subtask_ids = [row[0] for row in db.query(WorkflowSubtask.id).filter(WorkflowSubtask.stage_id == stage.id).all()]
        if subtask_ids:
            progress_rows = (
                db.query(ProjectSubtaskProgress.project_id, ProjectSubtaskProgress.subtask_id, ProjectSubtaskProgress.done_at)
                .filter(
                    ProjectSubtaskProgress.project_id.in_(by_id) if by_id else false(),
                    ProjectSubtaskProgress.subtask_id.in_(subtask_ids),
                    ProjectSubtaskProgress.done.is_(True),
                    ProjectSubtaskProgress.done_at.isnot(None),
                )
                .all()
            )
            progress_by_project: dict[uuid.UUID, dict[uuid.UUID, dt.datetime]] = {}
            for project_id, subtask_id, done_at in progress_rows:
                progress_by_project.setdefault(project_id, {})[subtask_id] = done_at
            for project_id, progress in progress_by_project.items():
                if set(progress) != set(subtask_ids):
                    continue
                _offer(project_id, max(_lisbon_date(value) for value in progress.values()))
        else:
            contacts = (
                db.query(ProjectStageProgress.project_id, ProjectStageProgress.contact_done_at)
                .filter(
                    ProjectStageProgress.stage_id == stage.id,
                    ProjectStageProgress.project_id.in_(by_id) if by_id else false(),
                    ProjectStageProgress.contact_done.is_(True),
                    ProjectStageProgress.contact_done_at.isnot(None),
                )
                .all()
            )
            for project_id, done_at in contacts:
                _offer(project_id, _lisbon_date(done_at))

    for project_id, day in process_dates.items():
        dates[project_id] = (day, by_id[project_id])
    return dates


def _completed_projects_query(db: Session, *, start: dt.date, end: dt.date, pm_person_id: uuid.UUID | None):
    dates = _completed_project_dates(db, pm_person_id=pm_person_id)
    return [(day, project) for day, project in dates.values() if start <= day <= end]


def completed_without_date(db: Session, *, pm_person_id: uuid.UUID | None = None) -> tuple[int, Decimal]:
    query = db.query(Project).filter(
        Project.deleted_at.is_(None),
        Project.lifecycle_status.in_(COMMISSIONING_LIFECYCLE_STATUSES),
    )
    if pm_person_id is not None:
        query = query.filter(Project.pm_person_id == pm_person_id)
    projects = query.all()
    dated = _completed_project_dates(db, pm_person_id=pm_person_id)
    missing = [project for project in projects if project.id not in dated]
    kwp = sum((Decimal(str(project.power_kwp)) for project in missing if project.power_kwp), start=ZERO)
    return len(missing), kwp


@dataclasses.dataclass
class CompletedTaskItem:
    id: uuid.UUID
    title: str
    project_id: uuid.UUID
    project_name: str
    completed_at: dt.datetime


@dataclasses.dataclass
class CompletedProcessStepItem:
    title: str
    completed_at: dt.datetime
    kind: str
    stage_title: str | None = None


@dataclasses.dataclass
class CompletedTasksWeeklyPm:
    pm_person_id: uuid.UUID | None
    pm_display_name: str | None
    tasks: list[CompletedTaskItem] = dataclasses.field(default_factory=list)
    process_steps: list[CompletedProcessStepItem] = dataclasses.field(default_factory=list)
    subtask_count: int = 0


@dataclasses.dataclass
class CompletedTasksWeeklyWeek:
    iso_year: int
    iso_week: int
    week_start: dt.date
    week_end: dt.date
    pms: list[CompletedTasksWeeklyPm]


def _week_start(day: dt.date) -> dt.date:
    return day - dt.timedelta(days=day.weekday())


def _lisbon_date(value: dt.datetime) -> dt.date:
    """Converte timestamps da BD (SQLite pode devolvê-los sem fuso) para Lisboa."""
    aware = value if value.tzinfo is not None else value.replace(tzinfo=dt.timezone.utc)
    return aware.astimezone(LISBON_TZ).date()


def _weekly_group(
    groups: dict[dt.date, dict[tuple[uuid.UUID | None, str | None], CompletedTasksWeeklyPm]],
    *,
    week_start: dt.date,
    project: Project,
) -> CompletedTasksWeeklyPm:
    key = (project.pm_person_id, project.pm.display_name if project.pm else None)
    return groups[week_start].setdefault(
        key,
        CompletedTasksWeeklyPm(pm_person_id=key[0], pm_display_name=key[1]),
    )


def completed_tasks_by_week(
    db: Session,
    ctx: AuthContext,
    *,
    from_date: dt.date | None = None,
    to_date: dt.date | None = None,
    project_id: uuid.UUID | None = None,
) -> list[CompletedTasksWeeklyWeek]:
    """Agrega conclusões datadas por semana ISO de Lisboa e PM do projeto.

    A interseção das duas queries de âmbito é intencional: `visible_tasks_query`
    limita a origem das tarefas e `visible_projects_query`, além de garantir o
    PM do agrupamento, exclui projetos inativos/removidos logicamente. Só
    `completed_at`/`done_at` são datas de conclusão; `updated_at` nunca é um
    substituto para uma conclusão histórica. `project_id`, quando indicado por
    um serviço que já autorizou o acesso ao projeto, restringe a agregação a
    esse projeto sem exigir permissões de consulta de tarefas no utilizador que
    pré-visualiza um relatório de cliente.
    """
    effective_to = to_date or today_lisbon()
    effective_from = from_date or (_week_start(effective_to) - dt.timedelta(days=49))
    if effective_from > effective_to:
        raise PerformanceError("O início do intervalo não pode ser posterior ao fim.")

    first_week = _week_start(effective_from)
    last_week = _week_start(effective_to)
    week_starts: list[dt.date] = []
    cursor = first_week
    while cursor <= last_week:
        week_starts.append(cursor)
        cursor += dt.timedelta(days=7)
    groups = {week: {} for week in week_starts}

    visible_project_ids = (
        visible_projects_query(db, ctx)
        .filter(Project.is_active.is_(True))
        .with_entities(Project.id)
        .subquery()
    )
    visible_project_select = select(visible_project_ids.c.id)

    task_query = visible_tasks_query(db, ctx) if project_id is None else db.query(Task)
    task_filters = [
        Task.project_id.in_(visible_project_select),
        Task.status == STATUS_DONE,
        Task.completed_at.isnot(None),
    ]
    if project_id is not None:
        task_filters.append(Task.project_id == project_id)
    tasks = (
        task_query
        .filter(*task_filters)
        .options(joinedload(Task.project).joinedload(Project.pm))
        .all()
    )
    for task in tasks:
        if task.completed_at is None:
            continue
        completed_date = _lisbon_date(task.completed_at)
        if not effective_from <= completed_date <= effective_to:
            continue
        project = task.project
        pm = _weekly_group(groups, week_start=_week_start(completed_date), project=project)
        pm.tasks.append(
            CompletedTaskItem(
                id=task.id,
                title=task.title,
                project_id=project.id,
                project_name=project.name,
                completed_at=task.completed_at,
            )
        )

    stage_rows = (
        db.query(ProjectStageProgress, Project, WorkflowStage)
        .join(Project, ProjectStageProgress.project_id == Project.id)
        .join(WorkflowStage, WorkflowStage.id == ProjectStageProgress.stage_id)
        .filter(
            Project.id.in_(visible_project_select),
            ProjectStageProgress.contact_done.is_(True),
            ProjectStageProgress.contact_done_at.isnot(None),
        )
    )
    if project_id is not None:
        stage_rows = stage_rows.filter(Project.id == project_id)
    for progress, project, stage in stage_rows.options(joinedload(Project.pm)).all():
        if progress.contact_done_at is None:
            continue
        completed_date = _lisbon_date(progress.contact_done_at)
        if not effective_from <= completed_date <= effective_to:
            continue
        pm = _weekly_group(groups, week_start=_week_start(completed_date), project=project)
        pm.process_steps.append(
            CompletedProcessStepItem(
                title=stage.title,
                completed_at=progress.contact_done_at,
                kind="stage",
            )
        )

    # ProjectSubtaskProgress.done_at is the timestamp of the effective
    # transition to done. Legacy/inferred records without it are excluded.
    subtask_rows = (
        db.query(ProjectSubtaskProgress, Project, WorkflowSubtask, WorkflowStage)
        .join(Project, ProjectSubtaskProgress.project_id == Project.id)
        .join(WorkflowSubtask, WorkflowSubtask.id == ProjectSubtaskProgress.subtask_id)
        .join(WorkflowStage, WorkflowStage.id == WorkflowSubtask.stage_id)
        .filter(
            Project.id.in_(visible_project_select),
            ProjectSubtaskProgress.done.is_(True),
            ProjectSubtaskProgress.done_at.isnot(None),
        )
    )
    if project_id is not None:
        subtask_rows = subtask_rows.filter(Project.id == project_id)
    for progress, project, subtask, stage in subtask_rows.options(joinedload(Project.pm)).all():
        if progress.done_at is None:
            continue
        completed_date = _lisbon_date(progress.done_at)
        if not effective_from <= completed_date <= effective_to:
            continue
        pm = _weekly_group(groups, week_start=_week_start(completed_date), project=project)
        pm.subtask_count += 1
        pm.process_steps.append(
            CompletedProcessStepItem(
                title=subtask.title,
                completed_at=progress.done_at,
                kind="subtask",
                stage_title=stage.title,
            )
        )

    result: list[CompletedTasksWeeklyWeek] = []
    for week in week_starts:
        pms = list(groups[week].values())
        for pm in pms:
            pm.tasks.sort(key=lambda item: (item.completed_at.isoformat(), item.title, str(item.id)))
            pm.process_steps.sort(key=lambda item: (item.completed_at.isoformat(), item.kind, item.title))
        pms.sort(key=lambda item: (item.pm_display_name is None, item.pm_display_name or ""))
        iso = week.isocalendar()
        result.append(
            CompletedTasksWeeklyWeek(
                iso_year=iso.year,
                iso_week=iso.week,
                week_start=week,
                week_end=week + dt.timedelta(days=6),
                pms=pms,
            )
        )
    return result


def _realized_value(
    db: Session, *, metric: str, start: dt.date, end: dt.date, pm_person_id: uuid.UUID | None
) -> Decimal:
    if metric in ("installations", "projects_completed"):
        return Decimal(len(_completed_projects_query(db, start=start, end=end, pm_person_id=pm_person_id)))
    if metric in ("kwp", "power_installed", "power_delivered"):
        rows = _completed_projects_query(db, start=start, end=end, pm_person_id=pm_person_id)
        total = sum((Decimal(str(project.power_kwp)) for _, project in rows if project.power_kwp), start=ZERO)
        return total
    if metric == "projects_certified":
        query = (
            db.query(ProjectLicensingData, Project)
            .join(Project, ProjectLicensingData.project_id == Project.id)
            .filter(ProjectLicensingData.certificate_date.isnot(None), Project.deleted_at.is_(None))
        )
        if pm_person_id is not None:
            query = query.filter(Project.pm_person_id == pm_person_id)
        rows = query.all()
        return Decimal(sum(1 for lic, _ in rows if start <= lic.certificate_date <= end))
    raise PerformanceError(f"Métrica desconhecida: {metric!r}")


@dataclasses.dataclass
class GoalProgress:
    goal: GoalPeriod
    realized: Decimal
    percent: float
    missing: Decimal
    expected_pace: Decimal
    projection: Decimal
    pace_status: str  # on_track | behind | ahead | no_target


def compute_goal_progress(db: Session, goal: GoalPeriod, *, today: dt.date | None = None) -> GoalProgress:
    today = today or dt.date.today()
    start, end = period_bounds(
        period_type=goal.period_type, year=goal.year, quarter=goal.quarter, semester=goal.semester, month=goal.month
    )
    realized = _realized_value(db, metric=goal.metric, start=start, end=end, pm_person_id=goal.pm_person_id)

    target = goal.target_value
    percent = float(realized / target * 100) if target > ZERO else 0.0
    missing = target - realized
    if missing < ZERO:
        missing = ZERO

    total_days = (end - start).days + 1
    elapsed_days = max(0, min((today - start).days + 1, total_days))
    # Quantizado a 3 casas decimais (mesma escala de GOAL_VALUE) — divisões
    # de Decimal sem isto produzem dízimas com dezenas de casas, inúteis
    # para apresentação.
    quantum = Decimal("0.001")
    expected_pace = (
        (target * Decimal(elapsed_days) / Decimal(total_days)).quantize(quantum) if total_days > 0 else ZERO
    )
    projection = (
        (realized / Decimal(elapsed_days) * Decimal(total_days)).quantize(quantum) if elapsed_days > 0 else ZERO
    )

    if target <= ZERO:
        pace_status = "no_target"
    elif realized >= expected_pace:
        pace_status = "ahead" if realized > expected_pace else "on_track"
    else:
        pace_status = "behind"

    return GoalProgress(
        goal=goal,
        realized=realized,
        percent=round(percent, 1),
        missing=missing,
        expected_pace=expected_pace,
        projection=projection,
        pace_status=pace_status,
    )


def visible_goals_query(db: Session, ctx: AuthContext):
    if ctx.has_permission(Perm.PERFORMANCE_VIEW_ALL):
        return db.query(GoalPeriod)
    if ctx.has_permission(Perm.PERFORMANCE_VIEW_OWN):
        return db.query(GoalPeriod).filter(
            (GoalPeriod.pm_person_id == ctx.person_id) | (GoalPeriod.scope == "company")
        )
    return db.query(GoalPeriod).filter(False)


def list_goals(
    db: Session,
    ctx: AuthContext,
    *,
    year: int | None = None,
    pm_person_id: uuid.UUID | None = None,
    period_type: str | None = None,
    quarter: int | None = None,
    semester: int | None = None,
    month: int | None = None,
) -> list[GoalPeriod]:
    query = visible_goals_query(db, ctx)
    if year is not None:
        query = query.filter(GoalPeriod.year == year)
    if pm_person_id is not None:
        query = query.filter(GoalPeriod.pm_person_id == pm_person_id)
    if period_type is not None:
        query = query.filter(GoalPeriod.period_type == period_type)
    if quarter is not None:
        query = query.filter(GoalPeriod.quarter == quarter)
    if semester is not None:
        query = query.filter(GoalPeriod.semester == semester)
    if month is not None:
        query = query.filter(GoalPeriod.month == month)
    return query.order_by(GoalPeriod.year.desc(), GoalPeriod.metric.asc()).all()


def create_goal(
    db: Session,
    *,
    period_type: str,
    year: int,
    quarter: int | None,
    semester: int | None,
    month: int | None,
    metric: str,
    target_value: Decimal,
    scope: str,
    pm_person_id: uuid.UUID | None,
    created_by_person_id: uuid.UUID | None,
    notes: str = "",
) -> GoalPeriod:
    if period_type not in PERIOD_TYPES:
        raise PerformanceError(f"Tipo de período inválido: {period_type!r}")
    if metric not in GOAL_METRICS:
        raise PerformanceError(f"Métrica inválida: {metric!r}")
    if target_value <= ZERO:
        raise PerformanceError("O objetivo tem de ser positivo.")
    period_bounds(period_type=period_type, year=year, quarter=quarter, semester=semester, month=month)

    goal = GoalPeriod(
        period_type=period_type,
        year=year,
        quarter=quarter,
        semester=semester,
        month=month,
        metric=metric,
        target_value=target_value,
        scope=scope,
        pm_person_id=pm_person_id,
        created_by_person_id=created_by_person_id,
        notes=notes,
    )
    db.add(goal)
    db.commit()
    db.refresh(goal)
    return goal


def update_goal(
    db: Session, *, goal: GoalPeriod, changes: dict, changed_by_person_id: uuid.UUID | None
) -> GoalPeriod:
    if "target_value" in changes and changes["target_value"] <= ZERO:
        raise PerformanceError("O objetivo tem de ser positivo.")
    for field_name, new_value in changes.items():
        old_value = getattr(goal, field_name)
        if old_value == new_value:
            continue
        db.add(
            GoalPeriodHistory(
                goal_period_id=goal.id,
                field_name=field_name,
                old_value=str(old_value) if old_value is not None else None,
                new_value=str(new_value) if new_value is not None else None,
                changed_by_person_id=changed_by_person_id,
                source="ui",
            )
        )
        setattr(goal, field_name, new_value)
    db.commit()
    db.refresh(goal)
    return goal


@dataclasses.dataclass
class PortfolioBreakdown:
    not_started: int
    in_progress: int
    completed: int
    kwp_not_started: Decimal
    kwp_in_progress: Decimal
    kwp_completed: Decimal
    certified_count: int
    pending_certification_count: int


def compute_portfolio_breakdown(db: Session, ctx: AuthContext) -> PortfolioBreakdown:
    """Distribuição do portefólio por estado — usa
    `compute_project_task_summary` (a mesma fonte de verdade do dashboard e
    da lista de projetos) para nunca divergir da definição de estado
    usada no resto da aplicação."""
    from app.services.projects import compute_project_task_summary, visible_projects_query

    projects = visible_projects_query(db, ctx).filter(Project.is_active.is_(True)).all()
    counts = {"nao_iniciado": 0, "em_curso": 0, "concluido": 0}
    kwp = {"nao_iniciado": ZERO, "em_curso": ZERO, "concluido": ZERO}
    certified = 0
    pending_certification = 0
    licensing_by_project = {
        lic.project_id: lic
        for lic in db.query(ProjectLicensingData).filter(
            ProjectLicensingData.project_id.in_([p.id for p in projects])
        )
    }
    for project in projects:
        summary = compute_project_task_summary(db, project.id)
        counts[summary.status] += 1
        if project.power_kwp:
            kwp[summary.status] += Decimal(str(project.power_kwp))
        licensing = licensing_by_project.get(project.id)
        if summary.status == "concluido":
            if licensing and licensing.certificate_date:
                certified += 1
            else:
                pending_certification += 1

    return PortfolioBreakdown(
        not_started=counts["nao_iniciado"],
        in_progress=counts["em_curso"],
        completed=counts["concluido"],
        kwp_not_started=kwp["nao_iniciado"],
        kwp_in_progress=kwp["em_curso"],
        kwp_completed=kwp["concluido"],
        certified_count=certified,
        pending_certification_count=pending_certification,
    )


def installations_and_kwp_by_year(
    db: Session, ctx: AuthContext, *, years_back: int = 5
) -> dict[int, dict[str, Decimal]]:
    """`{ano: {"installations": N, "kwp": Decimal}}` para os últimos
    `years_back` anos (incluindo o atual) — sem filtro de PM: é sempre o
    indicador histórico da operação inteira, disponível a quem tem
    `performance.view_all`/`view_own` (ver rota, que decide o âmbito)."""
    current_year = dt.date.today().year
    result: dict[int, dict[str, Decimal]] = {}
    for year in range(current_year - years_back + 1, current_year + 1):
        start, end = period_bounds(period_type="year", year=year, quarter=None, semester=None, month=None)
        rows = _completed_projects_query(db, start=start, end=end, pm_person_id=None)
        kwp_total = sum((Decimal(str(p.power_kwp)) for _, p in rows if p.power_kwp), start=ZERO)
        result[year] = {"installations": Decimal(len(rows)), "kwp": kwp_total}
    return result


@dataclasses.dataclass
class CumulativePoint:
    date: dt.date
    kwp: Decimal
    installations: int
    cumulative_kwp: Decimal
    cumulative_installations: int


def cumulative_built_by_day(db: Session, *, year: int) -> list[CumulativePoint]:
    """kWp e instalações construídas (comissionamento concluído) acumulados ao
    longo do ano — um ponto por dia com obras concluídas, pela mesma regra das
    metas (`_completed_projects_query`)."""
    start, end = period_bounds(period_type="year", year=year, quarter=None, semester=None, month=None)
    rows = _completed_projects_query(db, start=start, end=end, pm_person_id=None)
    by_day: dict[dt.date, list[Decimal]] = {}
    for day, project in rows:
        by_day.setdefault(day, []).append(Decimal(str(project.power_kwp)) if project.power_kwp else ZERO)
    points: list[CumulativePoint] = []
    total_kwp = ZERO
    total_count = 0
    for day in sorted(by_day):
        day_kwp = sum(by_day[day], start=ZERO)
        total_kwp += day_kwp
        total_count += len(by_day[day])
        points.append(CumulativePoint(day, day_kwp, len(by_day[day]), total_kwp, total_count))
    return points
