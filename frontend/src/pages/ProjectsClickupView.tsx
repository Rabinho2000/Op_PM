import { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Installer, LifecycleStatus, Person, ProcessCheckpoint, ProcessCheckpointKey, Project } from "../api/client";
import type { ProjectListColumn, ProjectListConfig } from "../api/projectListViews";
import type { ProjectLifecycleGroup } from "../utils/projectGrouping";
import { PROJECT_LIST_COLUMN_LABELS } from "../utils/projectListConfig";
import { Avatar, CheckpointBox, InstallerPicker, PaymentDots, PmPicker, ProvisionalCertificateBox, StatusDot, toneOf } from "./ProjectsClickupControls";
import "./ProjectsClickupView.css";

// Vista experimental «ClickUp»: a mesma lista (filtros, ordenação, colunas e
// grupos por estado vêm de ProjectsList), com um desenho mais compacto —
// grupos com etiqueta de cor sólida, círculo de estado em cada linha e
// avatares com iniciais para o PM. O círculo de estado, o avatar do PM e os
// pontos de pagamento abrem controlos rápidos (ProjectsClickupControls).

const PAYMENTS_LEGEND =
  "Adjudicação · Entrada de Obra · Fim de Obra · Certificado final — vazio: fatura por emitir; meio: fatura emitida; cheio: pagamento recebido";

const SHORT_LABELS: Partial<Record<ProjectListColumn, string>> = {
  project: "Nome",
  progress: "Progresso",
  power_kwp: "kWp",
  projeto_eletrotecnico: "P.E.",
  fps: "FPS",
  dgeg: "Registo DGEG",
  dgeg_provisorio: "Cert. provisório",
  installer: "Instalador",
  contact: "Contacto",
};

function shortDate(iso: string | null): string | null {
  const match = iso ? /^(\d{4})-(\d{2})-(\d{2})/.exec(iso) : null;
  if (!match) return null;
  const [, year, month, day] = match;
  return `${Number(day)}/${Number(month)}/${year.slice(2)}`;
}

function missingLabels(p: Project): string[] {
  return [
    !p.has_pm && "sem PM",
    !p.has_email && "sem email",
    !p.has_contact && "sem contacto",
    !p.has_coordinates && "sem coordenadas",
  ].filter((x): x is string => Boolean(x));
}

function Empty() {
  return <span className="cu-muted">–</span>;
}

export interface ClickupViewProps {
  groups: ProjectLifecycleGroup[];
  columns: ProjectListColumn[];
  statuses: LifecycleStatus[];
  collapsedGroups: Set<string>;
  onToggleGroup: (key: string) => void;
  origin: { pathname: string; search: string; hash: string };
  today: string;
  people: Person[];
  installers: Installer[];
  checkpoints: ProcessCheckpoint[];
  onProjectChanged: (project: Project) => void;
  /** Desenho clássico de uma célula, usado nas colunas sem versão compacta. */
  renderFallback: (column: ProjectListColumn, project: Project) => ReactNode;
  /** Opções de linha da vista (ações, etiquetas de aviso, controlos editáveis). */
  rowOptions?: ProjectListConfig["row_options"];
  /** Apagar projeto (só aparece com can_delete e as ações na linha ligadas). */
  onDelete?: (project: Project) => void;
}

const DEFAULT_ROW_OPTIONS = { show_row_actions: true, show_warning_tags: true, inline_controls: true };

export default function ProjectsClickupView({
  groups,
  columns,
  statuses,
  collapsedGroups,
  onToggleGroup,
  origin,
  today,
  people,
  installers,
  checkpoints,
  onProjectChanged,
  renderFallback,
  rowOptions = DEFAULT_ROW_OPTIONS,
  onDelete,
}: ClickupViewProps) {
  const inline = rowOptions.inline_controls;
  const checkpointByKey = new Map(checkpoints.map((checkpoint) => [checkpoint.key, checkpoint]));
  // O estado é o agrupamento — a coluna repetiria a etiqueta do grupo.
  const dataColumns = columns.filter((column) => column !== "project" && column !== "lifecycle");

  function cell(column: ProjectListColumn, project: Project): ReactNode {
    switch (column) {
      case "pm":
        return inline ? <PmPicker project={project} people={people} onChanged={onProjectChanged} /> : <Avatar name={project.pm_display_name} personId={project.pm_person_id} />;
      case "payments":
        return <PaymentDots project={project} onChanged={onProjectChanged} />;
      case "progress": {
        const value = Math.max(0, Math.min(100, Math.round(project.workflow_progress_percent)));
        return (
          <span className="cu-progress" title={`Progresso: ${value}%`}>
            <span className="cu-progress__track" aria-hidden="true">
              <span className="cu-progress__fill" style={{ width: `${value}%` }} />
            </span>
            <span className="cu-progress__value">{value}%</span>
          </span>
        );
      }
      case "overdue":
        return project.overdue_tasks_count > 0 ? (
          <span className="cu-pill cu-pill--danger">{project.overdue_tasks_count}</span>
        ) : (
          <Empty />
        );
      case "start_date":
        return shortDate(project.start_date) ?? <Empty />;
      case "power_kwp":
        return project.power_kwp === null ? <Empty /> : <span className="cu-num">{project.power_kwp.toLocaleString("pt-PT")}</span>;
      case "next_task": {
        if (!project.next_task_title) return <Empty />;
        const due = shortDate(project.next_task_due_date);
        const overdue = project.next_task_due_date !== null && project.next_task_due_date < today;
        return (
          <span className="cu-next" title={project.next_task_title}>
            <span className="cu-ellipsis">{project.next_task_title}</span>
            {due && <span className={`cu-next__due${overdue ? " cu-next__due--late" : ""}`}>{due}</span>}
          </span>
        );
      }
      case "warnings": {
        if (!rowOptions.show_warning_tags) return <Empty />;
        const tags = [
          ...(project.photos_pending_warning ? [{ label: "Fotos pendentes", warn: true }] : []),
          ...missingLabels(project).map((label) => ({ label, warn: false })),
        ];
        if (tags.length === 0) return <Empty />;
        const shown = tags.slice(0, 2);
        const hidden = tags.slice(2);
        return (
          <span className="cu-tags">
            {shown.map((tag) => (
              <span key={tag.label} className={`cu-tag${tag.warn ? " cu-tag--warn" : ""}`}>{tag.label}</span>
            ))}
            {hidden.length > 0 && (
              <span className="cu-tag" title={hidden.map((tag) => tag.label).join(", ")}>+{hidden.length}</span>
            )}
          </span>
        );
      }
      case "installer":
        return <InstallerPicker project={project} installers={installers} onChanged={onProjectChanged} />;
      case "visita_tecnica":
      case "projeto_eletrotecnico":
      case "fps":
      case "dgeg": {
        const checkpoint = checkpointByKey.get(column as ProcessCheckpointKey);
        return checkpoint ? <CheckpointBox project={project} checkpoint={checkpoint} onChanged={onProjectChanged} /> : <Empty />;
      }
      case "dgeg_provisorio":
        return (project.can_view_list_provisional_certificate ?? project.can_view_licensing_data) ? <ProvisionalCertificateBox project={project} onChanged={onProjectChanged} /> : <Empty />;
      case "client":
      case "address":
      case "notes": {
        const text = (column === "client" ? project.client_name : column === "address" ? project.address : project.notes)?.trim();
        return text ? <span className="cu-ellipsis" title={text}>{text}</span> : <Empty />;
      }
      default:
        return renderFallback(column, project);
    }
  }

  return (
    <div className="cu-list" role="region" aria-label="Lista de projetos" tabIndex={0}>
      <table className="cu-table">
        <caption className="sr-only">Lista de projetos</caption>
        <thead>
          <tr>
            <th scope="col" className="cu-col-name">{SHORT_LABELS.project}</th>
            {dataColumns.map((column) => (
              <th
                key={column}
                scope="col"
                className={`cu-col-${column}`}
                title={column === "payments" ? PAYMENTS_LEGEND : undefined}
              >
                {SHORT_LABELS[column] ?? PROJECT_LIST_COLUMN_LABELS[column]}
              </th>
            ))}
          </tr>
        </thead>
        {groups.map((group, index) => {
          const expanded = !collapsedGroups.has(group.key);
          const tone = toneOf(group.status);
          const bodyId = `cu-group-${index}`;
          return (
            <tbody key={group.key} id={bodyId} className={`cu-group cu-tone-${tone}`}>
              <tr className="cu-group__header">
                <th scope="rowgroup" colSpan={dataColumns.length + 1}>
                  <button
                    type="button"
                    className="cu-group__toggle"
                    aria-expanded={expanded}
                    aria-controls={bodyId}
                    aria-label={`${expanded ? "Recolher" : "Expandir"} grupo ${group.label} (${group.projects.length} projeto${group.projects.length === 1 ? "" : "s"})`}
                    onClick={() => onToggleGroup(group.key)}
                  >
                    <span className={`cu-chevron${expanded ? "" : " cu-chevron--closed"}`} aria-hidden="true">▾</span>
                    <span className="cu-group__pill">
                      <span className="cu-ring" aria-hidden="true" />
                      {group.label}
                    </span>
                    <span className="cu-group__count">{group.projects.length}</span>
                  </button>
                </th>
              </tr>
              {expanded &&
                group.projects.map((project) => (
                  <tr key={project.id} className={`cu-row${project.is_active ? "" : " cu-row--inactive"}`}>
                    <td className="cu-col-name">
                      <span className="cu-name">
                        <StatusDot
                          project={inline ? project : { ...project, can_change_status: false }}
                          statuses={statuses}
                          fallbackLabel={group.label}
                          onChanged={onProjectChanged}
                        />
                        <Link to={`/projects/${project.id}`} state={{ from: origin }} className="cu-name__link" title={project.name}>
                          {project.name}
                        </Link>
                        {!project.is_active && <span className="cu-tag">Inativo</span>}
                        {rowOptions.show_row_actions && project.can_delete === true && onDelete && (
                          <button
                            type="button"
                            className="cu-row-action"
                            aria-label="Apagar projeto"
                            title={`Apagar ${project.name}`}
                            onClick={() => onDelete(project)}
                          >
                            ×
                          </button>
                        )}
                      </span>
                    </td>
                    {dataColumns.map((column) => (
                      <td key={column} className={`cu-col-${column}`}>
                        {cell(column, project)}
                      </td>
                    ))}
                  </tr>
                ))}
              {expanded && <tr className="cu-group__spacer" aria-hidden="true"><td colSpan={dataColumns.length + 1} /></tr>}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}
