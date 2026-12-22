import { FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  errorMessage,
  collectProjectMaterial,
  consumeProjectMaterial,
  DEFAULT_TASK_TYPE_LABELS,
  deliverProjectMaterial,
  getProject,
  getProjectCosts,
  ProjectCosts as ProjectCostsData,
  getProjectCommunicationData,
  getProjectHistory,
  getProjectInstallationData,
  getProjectInventory,
  getProjectLicensingData,
  InventoryItem,
  InventoryMovement,
  InventoryOwner,
  getStoredInventoryOwner,
  INVENTORY_OWNER_STORAGE_KEY,
  listInventoryItems,
  listPeople,
  listTasks,
  Person,
  Project,
  ProjectCommunicationData,
  PROJECT_STATUS_LABELS,
  ProjectHistoryEntry,
  ProjectInstallationData,
  ProjectInventorySummary,
  ProjectLicensingData,
  releaseProjectMaterial,
  reserveProjectMaterial,
  reverseProjectMovement,
  returnProjectMaterial,
  Task,
  TASK_ALLOWED_NEXT_STATUSES,
  TASK_PRIORITY_LABELS,
  TaskStatus,
  updateProject,
  updateProjectCommunicationData,
  updateProjectInstallationData,
  updateProjectLicensingData,
  updateTask,
} from "../api/client";
import Icon from "../components/Icon";
import ProjectDeletionModal from "../components/ProjectDeletionModal";
import ProjectPrimaryPhoto from "../components/ProjectPrimaryPhoto";
import ProjectPaymentsCard from "../components/ProjectPaymentsCard";
import ProjectCosts from "../components/ProjectCosts";
import { formatEur } from "../utils/money";
import { LifecycleStatusControl, useLifecycleStatuses } from "../components/LifecycleStatus";
import { PmPicker, Popover } from "./ProjectsClickupControls";
import ProjectProcess from "../components/ProjectProcess";
import ClientReport from "../components/ClientReport";
import ProjectCableDesigns from "../components/ProjectCableDesigns";
import ProjectPvLayouts from "../components/ProjectPvLayouts";
import ProjectLicensingPanel from "../components/ProjectLicensingPanel";
import ProjectInventoryPanel, { inventoryAttentionCount } from "../components/ProjectInventoryPanel";
import ProjectSafetySheet from "../components/ProjectSafetySheet";
import WorkPlanCard from "../components/WorkPlan";
import TaskFormModal from "../components/TaskForm";
import TaskStatusControl, { useTaskStatusChange } from "../components/TaskStatusControl";
import { useToast } from "../components/Toast";
import { Alert, Badge, Card, EmptyState, ErrorState, LoadingState, Modal, ProgressBar } from "../components/ui";
import { useSession } from "../session/SessionContext";
import { formatDatePt, formatDateTimePt, relativeDayLabel, todayIsoLisbon } from "../utils/dates";
import { formatQuantity } from "../utils/quantities";
import {
  PROJECT_FIELD_LABELS,
  PROJECT_STATUS_TONES,
  TASK_PRIORITY_TONES,
  TASK_TYPE_ICONS,
} from "../utils/labels";
import "./ProjectDetail.css";
import EntityTag from "../components/EntityTag";

type TabKey =
  | "resumo"
  | "processo"
  | "cabos"
  | "layout"
  | "instalacao"
  | "licenciamento"
  | "seguranca"
  | "tarefas"
  | "inventario"
  | "custos"
  | "historico"
  | "cliente"
  | "relatorio";

type InventoryRefreshStatus = "loading" | "ready" | "error";

type InventoryRefreshState = {
  status: InventoryRefreshStatus;
  error: string | null;
};

// Campos de texto oferecidos no formulário de edição, por ordem. Só são
// mostrados os que o servidor indica em `project.editable_fields` (D-028).
const TEXT_FIELDS: { key: keyof Project; multiline?: boolean; type?: string }[] = [
  { key: "name" },
  { key: "client_name" },
  { key: "client_contact" },
  { key: "client_email", type: "email" },
  { key: "address" },
  { key: "start_date", type: "date" },
  { key: "upac_connection_date_raw", type: "date" },
  { key: "clickup_task_id" },
  { key: "role" },
  { key: "equipment_notes", multiline: true },
  { key: "injection_notes", multiline: true },
  { key: "om_notes", multiline: true },
  { key: "notes", multiline: true },
];

const STANDARD_ORDER = ["visita_tecnica", "preparacao_instalacao", "instalacao", "comissionamento", "fotos_drive"];

function stepClass(task: Task | undefined): string {
  if (!task) return "step";
  if (task.status === "done") return "step step--done";
  if (task.status === "blocked") return "step step--blocked";
  if (task.status === "in_progress") return "step step--active";
  return "step";
}

function EditProjectModal({
  project,
  onClose,
  onSaved,
}: {
  project: Project;
  onClose: () => void;
  onSaved: (p: Project) => void;
}) {
  const fields = TEXT_FIELDS.filter((f) => project.editable_fields.includes(f.key));
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => [f.key, (project[f.key] as string | null) ?? ""]))
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const changes: Record<string, string | null> = {};
    for (const f of fields) {
      const current = (project[f.key] as string | null) ?? "";
      if (draft[f.key] !== current) {
        // Datas vazias têm de ir como null (o servidor não aceita "").
        changes[f.key] = f.type === "date" && draft[f.key] === "" ? null : draft[f.key];
      }
    }
    if (Object.keys(changes).length === 0) {
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      onSaved(await updateProject(project.id, changes as Partial<Project>));
    } catch (err) {
      setError(errorMessage(err, "Não foi possível guardar as alterações."));
    } finally {
      setSaving(false);
    }
  }

  const adminOnlyHidden = project.editable_fields.length > 0 && !project.editable_fields.includes("name");

  return (
    <Modal
      title="Editar projeto"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" form="project-form" className="btn btn--primary" disabled={saving}>
            {saving ? "A guardar…" : "Guardar alterações"}
          </button>
        </>
      }
    >
      <form id="project-form" className="form-grid" onSubmit={handleSubmit}>
        {error && (
          <div className="span-2">
            <Alert tone="danger">{error}</Alert>
          </div>
        )}
        {adminOnlyHidden && (
          <div className="span-2">
            <Alert tone="info">
              Como PM deste projeto pode editar notas de acompanhamento. Dados do cliente, datas e atribuição são
              alterados pela Chefia de Operações.
            </Alert>
          </div>
        )}
        {fields.map((f) => (
          <div key={f.key} className={`field ${f.multiline ? "span-2" : ""}`}>
            <label htmlFor={`p-${f.key}`}>{PROJECT_FIELD_LABELS[f.key] ?? f.key}</label>
            {f.multiline ? (
              <textarea
                id={`p-${f.key}`}
                className="textarea"
                rows={3}
                value={draft[f.key]}
                onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
              />
            ) : (
              <input
                id={`p-${f.key}`}
                className="input"
                type={f.type ?? "text"}
                value={draft[f.key]}
                onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
              />
            )}
          </div>
        ))}
      </form>
    </Modal>
  );
}

// --- Dados satélite do projeto (instalação/licenciamento/comunicação) ---
// Um único componente genérico: cada secção só difere na lista de campos
// e na função de gravação — evita repetir três vezes o mesmo padrão de
// "ver -> editar -> guardar" já usado por EditProjectModal acima.

interface DataFieldConfig<T> {
  key: keyof T & string;
  label: string;
  type?: "text" | "email" | "number" | "date" | "checkbox";
  multiline?: boolean;
}

function DataFieldRow({ label, value, type }: { label: string; value: unknown; type?: DataFieldConfig<object>["type"] }) {
  let display: React.ReactNode;
  if (value === null || value === undefined || value === "") {
    display = <span className="muted">—</span>;
  } else if (type === "checkbox") {
    display = value ? "Sim" : "Não";
  } else if (type === "date") {
    display = formatDatePt(String(value));
  } else if (typeof value === "string" && value.includes("\n")) {
    display = <span style={{ whiteSpace: "pre-wrap" }}>{value}</span>;
  } else {
    display = String(value);
  }
  return (
    <>
      <dt>{label}</dt>
      <dd>{display}</dd>
    </>
  );
}

function DataSectionCard<T extends object>({
  title,
  icon,
  tone,
  fields,
  data,
  canView,
  canEdit,
  onSave,
}: {
  title: string;
  icon: Parameters<typeof Icon>[0]["name"];
  tone?: "brand" | "success" | "warning" | "danger" | "info" | "violet" | "neutral";
  fields: DataFieldConfig<T>[];
  data: T | null;
  canView: boolean;
  canEdit: boolean;
  onSave: (changes: Partial<T>) => Promise<T>;
}) {
  const { notify } = useToast();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Record<string, string | boolean>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!canView) {
    return (
      <Card title={title} icon={icon} tone={tone}>
        <EmptyState compact icon="lock" title="Sem permissão para ver estes dados." />
      </Card>
    );
  }

  if (data === null) {
    return (
      <Card title={title} icon={icon} tone={tone}>
        <LoadingState rows={4} />
      </Card>
    );
  }

  function startEditing() {
    const initial: Record<string, string | boolean> = {};
    for (const f of fields) {
      const value = data![f.key];
      initial[f.key] = f.type === "checkbox" ? Boolean(value) : value === null || value === undefined ? "" : String(value);
    }
    setDraft(initial);
    setError(null);
    setEditing(true);
  }

  async function handleSave() {
    const changes: Record<string, unknown> = {};
    for (const f of fields) {
      const current = data![f.key];
      const draftValue = draft[f.key];
      let normalized: unknown;
      if (f.type === "checkbox") normalized = Boolean(draftValue);
      else if (f.type === "number") normalized = draftValue === "" ? null : Number(draftValue);
      else normalized = draftValue === "" ? null : draftValue;
      const currentComparable = current ?? (f.type === "checkbox" ? false : null);
      if (String(normalized) !== String(currentComparable)) {
        changes[f.key] = normalized;
      }
    }
    if (Object.keys(changes).length === 0) {
      setEditing(false);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(changes as Partial<T>);
      setEditing(false);
      notify("Dados atualizados.", "success");
    } catch (err) {
      setError(errorMessage(err, "Não foi possível guardar as alterações."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card
      title={title}
      icon={icon}
      tone={tone}
      actions={
        canEdit && !editing ? (
          <button type="button" className="btn btn--sm" onClick={startEditing}>
            <Icon name="wrench" size={14} /> Editar
          </button>
        ) : undefined
      }
    >
      {error && (
        <div style={{ marginBottom: 12 }}>
          <Alert tone="danger">{error}</Alert>
        </div>
      )}
      {!editing ? (
        <dl className="kv">
          {fields.map((f) => (
            <DataFieldRow key={f.key} label={f.label} value={data[f.key]} type={f.type} />
          ))}
        </dl>
      ) : (
        <div className="form-grid">
          {fields.map((f) => (
            <div key={f.key} className={`field ${f.multiline ? "span-2" : ""}`}>
              <label htmlFor={`f-${f.key}`}>{f.label}</label>
              {f.type === "checkbox" ? (
                <input
                  id={`f-${f.key}`}
                  type="checkbox"
                  checked={Boolean(draft[f.key])}
                  onChange={(e) => setDraft({ ...draft, [f.key]: e.target.checked })}
                />
              ) : f.multiline ? (
                <textarea
                  id={`f-${f.key}`}
                  className="textarea"
                  rows={3}
                  value={(draft[f.key] as string) ?? ""}
                  onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                />
              ) : (
                <input
                  id={`f-${f.key}`}
                  className="input"
                  type={f.type === "number" ? "number" : f.type === "date" ? "date" : f.type === "email" ? "email" : "text"}
                  value={(draft[f.key] as string) ?? ""}
                  onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                />
              )}
            </div>
          ))}
          <div className="span-2" style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button type="button" className="btn" onClick={() => setEditing(false)} disabled={saving}>
              Cancelar
            </button>
            <button type="button" className="btn btn--primary" onClick={handleSave} disabled={saving}>
              {saving ? "A guardar…" : "Guardar"}
            </button>
          </div>
        </div>
      )}
    </Card>
  );
}

const INSTALLATION_FIELDS: DataFieldConfig<ProjectInstallationData>[] = [
  { key: "client_nif", label: "NIF" },
  { key: "contact_person_name", label: "Pessoa de contacto" },
  { key: "contact_person_role", label: "Função" },
  { key: "contact_email", label: "Email de contacto", type: "email" },
  { key: "contact_phone", label: "Telefone" },
  { key: "address", label: "Morada" },
  { key: "district", label: "Distrito" },
  { key: "municipality", label: "Concelho" },
  { key: "power_kwp", label: "Potência (kWp)", type: "number" },
  { key: "panel_count", label: "Nº de painéis", type: "number" },
  { key: "panel_power_wp", label: "Potência dos painéis (Wp)", type: "number" },
  { key: "inverters", label: "Inversores" },
  { key: "batteries", label: "Baterias" },
  { key: "has_backup", label: "Backup", type: "checkbox" },
  { key: "ev_chargers", label: "Carregadores VE" },
  { key: "installation_type", label: "Tipo de instalação" },
  { key: "injection_type", label: "Injeção" },
  { key: "om_notes", label: "O&M", multiline: true },
  { key: "notes", label: "Notas", multiline: true },
];

function isProjectTab(value: string | null): value is TabKey {
  return ["resumo", "processo", "cabos", "layout", "instalacao", "licenciamento", "seguranca", "tarefas", "inventario", "custos", "historico", "cliente", "relatorio"].includes(value ?? "");
}

function isSafeRouteSuffix(value: unknown, prefix: "?" | "#"): value is string {
  if (typeof value !== "string") return false;
  if (value === "") return true;
  if (!value.startsWith(prefix) || /[\u0000-\u001f\u007f]/.test(value)) return false;
  return prefix !== "?" || !value.includes("#");
}

function projectListReturnPath(state: unknown): string {
  if (state === null || typeof state !== "object" || Array.isArray(state)) return "/projects";
  const from = (state as { from?: unknown }).from;
  if (from === null || typeof from !== "object" || Array.isArray(from)) return "/projects";
  const origin = from as { pathname?: unknown; search?: unknown; hash?: unknown };
  if (
    origin.pathname !== "/projects" ||
    !isSafeRouteSuffix(origin.search, "?") ||
    !isSafeRouteSuffix(origin.hash, "#")
  ) return "/projects";
  return `/projects${origin.search}${origin.hash}`;
}

// Aviso «fotografias por colocar na Drive», compacto: uma etiqueta no cabeçalho
// que abre um pequeno painel com a explicação e «Marcar como colocadas».
function PhotosPendingButton({ canMarkDone, busy, onMarkDone }: { canMarkDone: boolean; busy: boolean; onMarkDone: () => void }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return (
    <>
      <button
        type="button"
        className="badge tone-warning project-detail-page__photos-pending"
        aria-haspopup="dialog"
        aria-expanded={anchor !== null}
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
      >
        <Icon name="camera" size={12} /> Fotografias por colocar na Drive
      </button>
      {anchor && (
        <Popover anchor={anchor} label="Fotografias por colocar na Drive" onClose={() => setAnchor(null)}>
          <div className="project-detail-page__photos-popover">
            <p className="small">
              A visita técnica ou o comissionamento já foram concluídos. Confirme que as fotografias estão na Drive e conclua a
              tarefa «Colocar fotos na Drive».
            </p>
            {canMarkDone && (
              <button
                type="button"
                className="btn btn--sm btn--primary"
                disabled={busy}
                onClick={() => {
                  onMarkDone();
                  setAnchor(null);
                }}
              >
                <Icon name="check" size={14} /> Marcar como colocadas
              </button>
            )}
          </div>
        </Popover>
      )}
    </>
  );
}

export default function ProjectDetail() {
  const { projectId } = useParams<{ projectId: string }>();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { notify } = useToast();
  const { can } = useSession();
  const navigate = useNavigate();
  const projectsReturnTo = projectListReturnPath(location.state);
  const [project, setProject] = useState<Project | null>(null);
  const lifecycleStatuses = useLifecycleStatuses();
  const [history, setHistory] = useState<ProjectHistoryEntry[] | null>(null);
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  // Erros por secção: uma falha de rede ou um 403 não pode passar por "sem dados".
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [costs, setCosts] = useState<ProjectCostsData | null>(null);
  const [costsError, setCostsError] = useState<string | null>(null);
  const [tasksError, setTasksError] = useState<string | null>(null);
  const [peopleError, setPeopleError] = useState<string | null>(null);
  const [installationData, setInstallationData] = useState<ProjectInstallationData | null>(null);
  const [licensingData, setLicensingData] = useState<ProjectLicensingData | null>(null);
  const [communicationData, setCommunicationData] = useState<ProjectCommunicationData | null>(null);
  const [inventory, setInventory] = useState<ProjectInventorySummary | null>(null);
  const [inventoryOwner, setInventoryOwner] = useState<InventoryOwner>(getStoredInventoryOwner);
  const [inventoryCatalog, setInventoryCatalog] = useState<InventoryItem[]>([]);
  const [inventoryItems, setInventoryItems] = useState<InventoryItem[]>([]);
  const [inventoryRefresh, setInventoryRefresh] = useState<InventoryRefreshState>({ status: "loading", error: null });
  const [inventoryCatalogRefresh, setInventoryCatalogRefresh] = useState<InventoryRefreshState>({ status: "loading", error: null });
  const [error, setError] = useState<string | null>(null);
  const [requestedTab, setTab] = useState<TabKey>("resumo");
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [creatingTask, setCreatingTask] = useState(false);
  const [justDone, setJustDone] = useState<string | null>(null);

  useEffect(() => {
    const requestedTab = searchParams.get("tab");
    setTab(isProjectTab(requestedTab) ? requestedTab : "resumo");
  }, [searchParams]);

  const chooseTab = (nextTab: TabKey) => {
    setTab(nextTab);
    const nextParams = new URLSearchParams(searchParams);
    if (nextTab === "resumo") nextParams.delete("tab");
    else nextParams.set("tab", nextTab);
    const query = nextParams.toString();
    navigate(
      {
        pathname: location.pathname,
        search: query ? `?${query}` : "",
        hash: location.hash,
      },
      { replace: true, state: location.state }
    );
  };

  const hasProjectScope = project?.can_view_project_scope === true;
  const canViewInstallation = hasProjectScope && can("project.view_installation_data");
  const canEditInstallation = project?.can_view_project_scope === true && can("project.edit_installation_data");
  const canViewLicensing = hasProjectScope && can("project.view_licensing_data");
  const canEditLicensing = hasProjectScope && can("project.edit_licensing_data");
  const canViewCommunication = hasProjectScope && can("project.view_communication_data");
  const canEditCommunication = hasProjectScope && can("project.edit_communication_data");
  // Credenciais, SIM e excedente: só as flags `can_*` do ProjectRead (permissão + âmbito, calculadas
  // no servidor). Não se deduzem de /api/me nem de editable_fields. O servidor valida cada escrita.
  const canEditCredentials = project?.can_edit_credentials === true;
  const canRevealCredentials = project?.can_reveal_credentials === true;
  const canEditSimCards = project?.can_edit_sim_cards === true;
  const canRevealSimSecrets = project?.can_reveal_sim_secrets === true;
  const canEditSurplusContracts = project?.can_edit_surplus_contracts === true;
  const canViewCableDesigns = hasProjectScope && can("cable_design.view");
  const canViewInventory = hasProjectScope && can("inventory.view");
  const canViewCosts = hasProjectScope && can("cost.view");
  const canOperateInventory =
    can("inventory.allocate_project") ||
    can("inventory.consume_project") ||
    can("inventory.release_project") ||
    can("inventory.deliver_project") ||
    can("inventory.collect_project");
  const canReverseInventory = can("inventory.reverse_project");

  const refreshInventoryItems = useCallback(async (): Promise<boolean> => {
    if (!canViewInventory) return true;
    setInventoryCatalogRefresh({ status: "loading", error: null });
    try {
      const items = await listInventoryItems(inventoryOwner);
      setInventoryCatalog(items);
      setInventoryItems(items.filter((item) => item.is_active));
      setInventoryCatalogRefresh({ status: "ready", error: null });
      return true;
    } catch (err) {
      setInventoryCatalogRefresh({
        status: "error",
        error: errorMessage(err, "Não foi possível atualizar o catálogo de inventário."),
      });
      return false;
    }
  }, [canViewInventory, inventoryOwner]);

  const refreshProjectInventory = useCallback(async (): Promise<boolean> => {
    if (!projectId || !canViewInventory) return true;
    setInventoryRefresh({ status: "loading", error: null });
    try {
      setInventory(await getProjectInventory(projectId, inventoryOwner));
      setInventoryRefresh({ status: "ready", error: null });
      return true;
    } catch (err) {
      setInventoryRefresh({
        status: "error",
        error: errorMessage(err, "Não foi possível atualizar o inventário."),
      });
      return false;
    }
  }, [projectId, canViewInventory, inventoryOwner]);

  const loadHistory = useCallback(() => {
    if (!projectId || !hasProjectScope) return;
    setHistoryError(null);
    setHistory(null);
    getProjectHistory(projectId)
      .then(setHistory)
      .catch((e) => setHistoryError(errorMessage(e)));
  }, [projectId, hasProjectScope]);

  const loadTasks = useCallback(() => {
    if (!projectId) return;
    setTasksError(null);
    setTasks(null);
    listTasks({ project_id: projectId })
      .then(setTasks)
      .catch((e) => setTasksError(errorMessage(e)));
  }, [projectId]);

  useEffect(() => {
    setCosts(null);
    setCostsError(null);
    if (!projectId || !canViewCosts) return;
    let cancelled = false;
    getProjectCosts(projectId)
      .then((data) => !cancelled && setCosts(data))
      .catch((e) => !cancelled && setCostsError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, [projectId, canViewCosts]);

  const loadPeople = useCallback(() => {
    setPeopleError(null);
    listPeople()
      .then(setPeople)
      .catch((e) => setPeopleError(errorMessage(e)));
  }, []);

  const loadProject = useCallback(() => {
    if (!projectId) return;
    setError(null);
    getProject(projectId)
      .then(setProject)
      .catch((e) => setError(errorMessage(e)));
  }, [projectId]);

  // Sub-recursos dependentes do âmbito: não voltam a pedir o projeto quando este chega.
  const loadScoped = useCallback(async (): Promise<boolean> => {
    if (!projectId) return true;
    if (hasProjectScope) {
      getProjectHistory(projectId)
        .then((rows) => {
          setHistory(rows);
          setHistoryError(null);
        })
        .catch((e) => {
          setHistory(null);
          setHistoryError(errorMessage(e));
        });
      listTasks({ project_id: projectId })
        .then((rows) => {
          setTasks(rows);
          setTasksError(null);
        })
        .catch((e) => {
          setTasks(null);
          setTasksError(errorMessage(e));
        });
    } else {
      setHistory(null);
      setTasks(null);
      setHistoryError(null);
      setTasksError(null);
    }
    if (canViewInstallation) {
      getProjectInstallationData(projectId)
        .then(setInstallationData)
        .catch(() => setInstallationData(null));
    }
    if (canViewLicensing) {
      getProjectLicensingData(projectId)
        .then(setLicensingData)
        .catch(() => setLicensingData(null));
    }
    if (canViewCommunication) {
      getProjectCommunicationData(projectId)
        .then(setCommunicationData)
        .catch(() => setCommunicationData(null));
    }
    const refreshResults = canViewInventory
      ? await Promise.all([refreshProjectInventory(), refreshInventoryItems()])
      : [true, true];
    return refreshResults.every(Boolean);
  }, [
    projectId,
    hasProjectScope,
    canViewInstallation,
    canViewLicensing,
    canViewCommunication,
    canViewInventory,
    refreshProjectInventory,
    refreshInventoryItems,
  ]);

  const load = useCallback((): Promise<boolean> => {
    loadProject();
    return loadScoped();
  }, [loadProject, loadScoped]);

  useEffect(() => {
    try {
      localStorage.setItem(INVENTORY_OWNER_STORAGE_KEY, inventoryOwner);
    } catch {
      // LocalStorage pode estar indisponível em modo privado.
    }
  }, [inventoryOwner]);

  useEffect(() => {
    loadProject();
  }, [loadProject]);
  useEffect(() => {
    void loadScoped();
  }, [loadScoped]);
  useEffect(() => {
    loadPeople();
  }, [loadPeople]);

  const { change: changeStatus, busyId } = useTaskStatusChange(
    useCallback(
      (updated: Task) => {
        if (updated.status === "done") {
          setJustDone(updated.id);
          window.setTimeout(() => setJustDone(null), 1200);
        }
        load();
      },
      [load]
    )
  );

  async function handleAssign(task: Task, personId: string) {
    try {
      await updateTask(task.id, { assigned_to_person_id: personId || null });
      notify("Responsável atualizado.", "success");
      load();
    } catch (e) {
      notify(errorMessage(e, "Não foi possível atualizar o responsável."), "error");
    }
  }

  if (error) {
    return (
      <>
        <Link to={projectsReturnTo} className="back-link">
          <Icon name="arrowLeft" size={16} /> Projetos
        </Link>
        <div className="card">
          <ErrorState message={error} onRetry={load} />
        </div>
      </>
    );
  }

  if (!project) {
    return (
      <>
        <Link to={projectsReturnTo} className="back-link">
          <Icon name="arrowLeft" size={16} /> Projetos
        </Link>
        <div className="card">
          <LoadingState label="A carregar o projeto…" rows={6} />
        </div>
      </>
    );
  }

  const today = todayIsoLisbon();
  const byType = new Map((tasks ?? []).map((t) => [t.task_type, t]));
  const photosTask = byType.get("fotos_drive");
  const canEdit = project.editable_fields.length > 0;
  // O SafetySheetRead não traz `can_edit`; reutiliza-se o âmbito de edição do
  // ProjectRead e respeita-se também a permissão dedicada aceite pelo PUT.
  const canEditSafetySheet = canEdit || can("project.safety_sheet.edit");
  const openTasks = (tasks ?? []).filter((t) => t.status !== "done" && t.status !== "cancelled");
  const inventoryRefreshFailed = inventoryRefresh.status === "error" || inventoryCatalogRefresh.status === "error";
  const inventoryRefreshBusy = inventoryRefresh.status === "loading" || inventoryCatalogRefresh.status === "loading";

  const tabs: { key: TabKey; label: string; count?: number }[] = [
    { key: "resumo", label: "Resumo" },
    ...(hasProjectScope ? [{ key: "processo" as TabKey, label: "Processo" }] : []),
    ...(canViewCableDesigns ? [{ key: "cabos" as TabKey, label: "Cabos" }] : []),
    ...(hasProjectScope ? [{ key: "layout" as TabKey, label: "Layout FV" }] : []),
    ...(canViewInstallation ? [{ key: "instalacao" as TabKey, label: "Dados da instalação" }] : []),
    ...(canViewLicensing || canViewCommunication ? [{ key: "licenciamento" as TabKey, label: "Licenciamento e comunicações" }] : []),
    ...(hasProjectScope ? [{ key: "seguranca" as TabKey, label: "Segurança" }] : []),
    ...(hasProjectScope ? [{ key: "tarefas" as TabKey, label: "Tarefas", count: tasks?.length }] : []),
    ...(canViewInventory ? [{ key: "inventario" as TabKey, label: "Inventário", count: inventoryAttentionCount(inventory) || undefined }] : []),
    ...(canViewCosts ? [{ key: "custos" as TabKey, label: "Custos" }] : []),
    ...(hasProjectScope ? [{ key: "historico" as TabKey, label: "Histórico", count: history?.length }] : []),
    ...(hasProjectScope ? [{ key: "cliente" as TabKey, label: "Cliente" }] : []),
    ...(hasProjectScope ? [{ key: "relatorio" as TabKey, label: "Relatório semanal" }] : []),
  ];
  // `?tab=` só vale para separadores que o âmbito atual oferece; fora disso (ex.: PM em projeto
  // alheio) cai em "resumo" e nenhum componente que peça sub-recursos é montado.
  const tab: TabKey = tabs.some((t) => t.key === requestedTab) ? requestedTab : "resumo";

  return (
    <div className="project-detail-page">
      <Link to={projectsReturnTo} className="back-link">
        <Icon name="arrowLeft" size={16} /> Projetos
      </Link>

      <ProjectPrimaryPhoto
        key={project.id}
        projectId={project.id}
        hasPhoto={project.has_project_photo}
        canEdit={project.can_edit_project_photo}
        onPhotoChanged={(hasPhoto) => setProject((current) => (
          current?.id === project.id ? { ...current, has_project_photo: hasPhoto } : current
        ))}
        aside={
          <div className="project-detail-page__actions" aria-label="Progresso e ações do projeto">
            <div className="small muted project-detail-page__progress-label">Progresso do workflow</div>
            <ProgressBar value={project.workflow_progress_percent} label="Progresso do workflow" />
            {canEdit && (
              <button type="button" className="btn btn--primary btn--block btn--sm project-detail-page__edit" onClick={() => setEditing(true)}>
                <Icon name="wrench" size={14} /> Editar projeto
              </button>
            )}
            {project.can_delete === true && (
              <button type="button" className="btn btn--danger btn--block btn--sm project-detail-page__delete" onClick={() => setDeleting(true)}>
                Apagar projeto
              </button>
            )}
          </div>
        }
      >
        <div className="hero__main project-detail-page__summary">
          <div className="badges project-detail-page__status">
            {/* Estado do projeto (Preparação, Construção…), alterável aqui; o estado das
                tarefas fica nos Dados do projeto. */}
            <LifecycleStatusControl project={project} statuses={lifecycleStatuses} onChanged={setProject} />
            {!project.is_active && <Badge>Inativo</Badge>}
            {project.overdue_tasks_count > 0 && (
              <Badge tone="danger">
                {project.overdue_tasks_count} tarefa{project.overdue_tasks_count > 1 ? "s" : ""} atrasada
                {project.overdue_tasks_count > 1 ? "s" : ""}
              </Badge>
            )}
            {project.photos_pending_warning && (
              <PhotosPendingButton
                canMarkDone={Boolean(
                  photosTask?.can_edit && TASK_ALLOWED_NEXT_STATUSES[photosTask.status].includes("done") && photosTask.status !== "done",
                )}
                busy={photosTask ? busyId === photosTask.id : false}
                onMarkDone={() => photosTask && changeStatus(photosTask, "done")}
              />
            )}
          </div>
          <h1 id="project-title">{project.name}</h1>
          <div className="muted small project-detail-page__metadata">
            <span className="project-detail-page__meta project-detail-page__meta--pm">
              <span className="project-detail-page__meta-label">PM</span>
              <PmPicker project={project} people={people} onChanged={setProject} />
            </span>
            <span className="project-detail-page__meta">Cliente: {project.client_name ?? "por identificar"}</span>
            <span className="project-detail-page__meta">Início: {formatDatePt(project.start_date)}</span>
            {project.power_kwp !== null && <span className="project-detail-page__meta">{project.power_kwp.toLocaleString("pt-PT")} kWp</span>}
          </div>
          {costs && (
            <div className="small project-detail-page__metadata project-detail-page__costs" aria-label="Custos da obra">
              <span className="project-detail-page__meta project-detail-page__cost" data-testid="header-expected-cost">
                <span className="muted">Custo esperado</span> <strong>{formatEur(costs.expected_cost_total)}</strong>
              </span>
              <span className="project-detail-page__meta project-detail-page__cost" data-testid="header-sale-price">
                <span className="muted">Preço de venda</span> <strong>{formatEur(costs.sale_price)}</strong>
              </span>
              {costs.actual_cost_total !== null && (
                <span className="project-detail-page__meta project-detail-page__cost" data-testid="header-actual-cost">
                  <span className="muted">Custo real</span> <strong>{formatEur(costs.actual_cost_total)}</strong>
                </span>
              )}
            </div>
          )}
          <div className="steps project-detail-page__steps" aria-label="Checklist padrão">
            {STANDARD_ORDER.map((type) => {
              const task = byType.get(type);
              return (
                <span key={type} className={stepClass(task)}>
                  <Icon name={task?.status === "done" ? "check" : TASK_TYPE_ICONS[type]} size={12} />
                  {DEFAULT_TASK_TYPE_LABELS[type]}
                </span>
              );
            })}
          </div>
        </div>
      </ProjectPrimaryPhoto>



      <div className="tabs project-detail-page__tabs" role="tablist" aria-label="Secções do projeto">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            id={`tab-${t.key}`}
            aria-selected={tab === t.key}
            aria-controls={`panel-${t.key}`}
            tabIndex={tab === t.key ? 0 : -1}
            className="tab"
            onClick={() => chooseTab(t.key)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
              const idx = tabs.findIndex((x) => x.key === tab);
              const next = tabs[(idx + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
              chooseTab(next.key);
              document.getElementById(`tab-${next.key}`)?.focus();
            }}
          >
            {t.label}
            {t.count !== undefined && <span className="tab__count">{t.count}</span>}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === "processo" && <ProjectProcess projectId={project.id} />}

        {tab === "cabos" && canViewCableDesigns && <ProjectCableDesigns projectId={project.id} />}
        {tab === "layout" && hasProjectScope && <ProjectPvLayouts projectId={project.id} />}
        {tab === "custos" && canViewCosts && (
          <ProjectCosts projectId={project.id} projectName={project.name} costs={costs} error={costsError} onChanged={setCosts} />
        )}

        {tab === "resumo" && (
          <div className="project-summary">
          <div className="project-summary__top">
            <Card title="Dados do projeto" icon="folder">
              <dl className="kv">
                <dt>Nome</dt>
                <dd>{project.name}</dd>
                {hasProjectScope && (
                  <>
                    <dt>Tarefas</dt>
                    <dd>{PROJECT_STATUS_LABELS[project.status]}</dd>
                  </>
                )}
                <dt>PM</dt>
                <dd>{project.pm_display_name ? <EntityTag kind="person" id={project.pm_person_id} name={project.pm_display_name} /> : "—"}</dd>
                <dt>Data de início</dt>
                <dd>{formatDatePt(project.start_date)}</dd>
                <dt>Potência</dt>
                <dd>{project.power_kwp !== null ? `${project.power_kwp.toLocaleString("pt-PT")} kWp` : project.power_raw ?? "—"}</dd>
                <dt>Estado no ClickUp</dt>
                <dd>{project.clickup_status_mirror ?? "—"}</dd>
                <dt>Papel / observação</dt>
                <dd>{project.role || "—"}</dd>
                <dt>Notas</dt>
                <dd style={{ whiteSpace: "pre-wrap" }}>{project.notes || "—"}</dd>
                {project.equipment_notes && (
                  <>
                    <dt>Equipamento</dt>
                    <dd style={{ whiteSpace: "pre-wrap" }}>{project.equipment_notes}</dd>
                  </>
                )}
              </dl>
            </Card>
            {hasProjectScope && <WorkPlanCard project={project} onChanged={setProject} />}
            {project.payments != null && (
              <ProjectPaymentsCard project={project} onProjectChanged={setProject} />
            )}
          </div>
          <div className="project-summary__bottom">
              <Card title="Próximo passo" icon="flag" tone="info">
                {project.next_task_title ? (
                  <>
                    <div style={{ fontWeight: 650 }}>{project.next_task_title}</div>
                    <div
                      className={`small ${
                        project.next_task_due_date && project.next_task_due_date < today ? "text-danger" : "muted"
                      }`}
                    >
                      {project.next_task_due_date
                        ? `Prazo ${formatDatePt(project.next_task_due_date)} · ${relativeDayLabel(project.next_task_due_date, today)}`
                        : "Sem prazo definido"}
                    </div>
                  </>
                ) : (
                  <p className="small muted" style={{ margin: 0 }}>Sem tarefas em aberto.</p>
                )}
              </Card>
              <Card title="Dados em falta" icon="info" tone="warning">
                {project.has_pm && project.has_email && project.has_contact && project.has_coordinates ? (
                  <p className="small muted" style={{ margin: 0 }}>Dados completos.</p>
                ) : (
                  <div className="badges">
                    {!project.has_pm && <Badge tone="warning">PM</Badge>}
                    {!project.has_email && <Badge tone="warning">Email do cliente</Badge>}
                    {!project.has_contact && <Badge tone="warning">Contacto do cliente</Badge>}
                    {!project.has_coordinates && <Badge tone="warning">Coordenadas</Badge>}
                  </div>
                )}
              </Card>
              <Card title="Tarefas em aberto" icon="tasks">
                <div className="stat__value">{tasks === null ? (tasksError ? "—" : "…") : openTasks.length}</div>
                <button type="button" className="btn btn--sm" style={{ marginTop: 8 }} onClick={() => chooseTab("tarefas")}>
                  Ver tarefas
                </button>
              </Card>
          </div>
          </div>
        )}

        {tab === "instalacao" && (
          <DataSectionCard
            title="Dados da instalação"
            icon="wrench"
            fields={INSTALLATION_FIELDS}
            data={installationData}
            canView={canViewInstallation}
            canEdit={canEditInstallation}
            onSave={async (changes) => {
              const updated = await updateProjectInstallationData(project.id, changes);
              setInstallationData(updated);
              return updated;
            }}
          />
        )}

        {tab === "licenciamento" && (
          <ProjectLicensingPanel
            projectId={project.id}
            installerName={project.installer_name ?? null}
            licensing={licensingData}
            communication={communicationData}
            canViewLicensing={canViewLicensing}
            canEditLicensing={canEditLicensing}
            canViewCommunication={canViewCommunication}
            canEditCommunication={canEditCommunication}
            canEditCredentials={canEditCredentials}
            canRevealCredentials={canRevealCredentials}
            canEditSimCards={canEditSimCards}
            canRevealSimSecrets={canRevealSimSecrets}
            canEditSurplusContracts={canEditSurplusContracts}
            onLicensingSaved={setLicensingData}
            onCommunicationSaved={setCommunicationData}
          />
        )}

        {tab === "seguranca" && <ProjectSafetySheet projectId={project.id} canEdit={canEditSafetySheet} />}

        {tab === "tarefas" && (
          <Card
            title="Tarefas do projeto"
            icon="tasks"
            flush
            actions={
              project.can_manage_tasks ? (
                <button type="button" className="btn btn--primary btn--sm" onClick={() => setCreatingTask(true)}>
                  <Icon name="plus" size={14} /> Nova tarefa
                </button>
              ) : undefined
            }
          >
            {peopleError && (
              <Alert
                tone="warning"
                title="Não foi possível carregar a lista de pessoas."
                action={
                  <button type="button" className="btn btn--sm" onClick={loadPeople}>
                    Tentar novamente
                  </button>
                }
              >
                Não é possível atribuir responsáveis até a lista ser carregada. {peopleError}
              </Alert>
            )}
            {tasks === null && !tasksError && <LoadingState />}
            {tasks === null && tasksError && <ErrorState message={tasksError} onRetry={loadTasks} />}
            {tasks?.length === 0 && <EmptyState icon="tasks" title="Sem tarefas neste projeto." />}
            {tasks && tasks.length > 0 && (
              <div className="table-wrap">
                <table className="table">
                  <caption className="sr-only">Tarefas do projeto</caption>
                  <thead>
                    <tr>
                      <th scope="col">Tarefa</th>
                      <th scope="col">Responsável</th>
                      <th scope="col">Prioridade</th>
                      <th scope="col">Prazo</th>
                      <th scope="col">Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tasks.map((t) => (
                      <tr
                        key={t.id}
                        className={`${t.is_overdue ? "row--danger" : t.priority === "urgent" ? "row--urgent" : ""} ${
                          justDone === t.id ? "just-done" : ""
                        }`}
                      >
                        <td>
                          <span className="cell-title">
                            {t.task_type === "custom" ? t.title : DEFAULT_TASK_TYPE_LABELS[t.task_type] ?? t.title}
                          </span>
                          {(t.notes || t.description) && <span className="cell-sub">{t.notes || t.description}</span>}
                        </td>
                        <td>
                          {t.can_edit ? (
                            <select
                              className="select select--compact"
                              aria-label={`Responsável por ${t.title}`}
                              value={t.assigned_to_person_id ?? ""}
                              onChange={(e) => handleAssign(t, e.target.value)}
                            >
                              <option value="">— sem responsável —</option>
                              {people.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.display_name}
                                </option>
                              ))}
                            </select>
                          ) : (
                            t.assigned_to_display_name ? (
                              <EntityTag kind="person" id={t.assigned_to_person_id} name={t.assigned_to_display_name} />
                            ) : (
                              <span className="muted">—</span>
                            )
                          )}
                        </td>
                        <td>
                          <Badge tone={TASK_PRIORITY_TONES[t.priority]}>{TASK_PRIORITY_LABELS[t.priority]}</Badge>
                        </td>
                        <td className={`nowrap ${t.is_overdue ? "text-danger" : ""}`}>
                          {formatDatePt(t.due_date)}
                          {t.is_overdue && <span className="cell-sub text-danger">atrasada</span>}
                        </td>
                        <td>
                          <TaskStatusControl
                            task={t}
                            busy={busyId === t.id}
                            onChange={(task, status: TaskStatus) => changeStatus(task, status)}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        )}

        {tab === "inventario" && (
          <>
            <div className="cluster section-gap" role="group" aria-label="Inventário por proprietário">
              <button type="button" className={`btn btn--sm${inventoryOwner === "solcor" ? " btn--primary" : ""}`} aria-pressed={inventoryOwner === "solcor"} onClick={() => setInventoryOwner("solcor")}>
                Solcor
              </button>
              <button type="button" className={`btn btn--sm${inventoryOwner === "verde_milenar" ? " btn--primary" : ""}`} aria-pressed={inventoryOwner === "verde_milenar"} onClick={() => setInventoryOwner("verde_milenar")}>
                Verde Milenar
              </button>
            </div>
            {inventoryRefreshFailed && (
              <Alert
                tone="danger"
                title="Inventário desatualizado"
                action={
                  <button type="button" className="btn btn--sm" onClick={() => void load()} disabled={inventoryRefreshBusy}>
                    {inventoryRefreshBusy ? "A atualizar…" : "Tentar novamente"}
                  </button>
                }
              >
                {inventoryRefresh.status === "error" && (
                  <div>
                    <strong>Não foi possível atualizar o inventário.</strong> {inventoryRefresh.error}
                  </div>
                )}
                {inventoryCatalogRefresh.status === "error" && (
                  <div>
                    <strong>Não foi possível atualizar o catálogo.</strong> {inventoryCatalogRefresh.error}
                  </div>
                )}
                {inventory !== null && <div>Os dados apresentados são os últimos conhecidos até o refresh terminar.</div>}
              </Alert>
            )}
            <ProjectInventoryPanel
              key={`${project.id}:${inventoryOwner}`}
              projectId={project.id}
              projectName={project.name}
              owner={inventoryOwner}
              summary={inventory}
              loading={inventoryRefresh.status === "loading"}
              catalog={inventoryCatalog}
              catalogReady={inventoryCatalogRefresh.status === "ready"}
              onChanged={load}
            />
          </>
        )}

        {tab === "historico" && (
          <Card title="Histórico de alterações" icon="history">
            {history === null && !historyError && <LoadingState />}
            {history === null && historyError && <ErrorState message={historyError} onRetry={loadHistory} />}
            {history?.length === 0 && <EmptyState compact icon="history" title="Sem alterações registadas." />}
            {history && history.length > 0 && (
              <ol className="timeline">
                {history.map((h) => (
                  <li key={h.id}>
                    <div>
                      <strong>{PROJECT_FIELD_LABELS[h.field_name] ?? h.field_name}</strong>:{" "}
                      <span className="muted">{h.old_value || "(vazio)"}</span> → {h.new_value || "(vazio)"}
                    </div>
                    <div className="small muted">
                      {h.changed_by_person_name ?? "Sistema"} · {formatDateTimePt(h.changed_at)}
                      {h.source !== "ui" && ` · origem: ${h.source}`}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        )}

        {tab === "relatorio" && <ClientReport projectId={project.id} />}

        {tab === "cliente" && (
          <Card title="Informação do cliente" icon="user">
            <dl className="kv">
              <dt>Cliente</dt>
              <dd>{project.client_name ?? <span className="muted">por identificar</span>}</dd>
              <dt>Contacto</dt>
              <dd>{project.client_contact ?? <span className="muted">em falta</span>}</dd>
              <dt>Email</dt>
              <dd>
                {project.client_email ? (
                  <a href={`mailto:${project.client_email}`}>{project.client_email}</a>
                ) : (
                  <span className="muted">em falta</span>
                )}
              </dd>
              <dt>Morada</dt>
              <dd>{project.address ?? <span className="muted">em falta</span>}</dd>
              <dt>Coordenadas</dt>
              <dd>
                {project.lat !== null && project.lon !== null ? (
                  `${project.lat.toFixed(4)}, ${project.lon.toFixed(4)}`
                ) : (
                  <span className="muted">em falta</span>
                )}
              </dd>
            </dl>
          </Card>
        )}
      </div>

      {editing && (
        <EditProjectModal
          project={project}
          onClose={() => setEditing(false)}
          onSaved={(p) => {
            setProject(p);
            setEditing(false);
            notify("Projeto atualizado.", "success");
            load();
          }}
        />
      )}
      {creatingTask && (
        <TaskFormModal
          projects={[project]}
          people={people}
          fixedProjectId={project.id}
          onClose={() => setCreatingTask(false)}
          onCreated={() => {
            setCreatingTask(false);
            notify("Tarefa criada.", "success");
            chooseTab("tarefas");
            load();
          }}
        />
      )}
      {deleting && (
        <ProjectDeletionModal
          project={project}
          onClose={() => setDeleting(false)}
          onDeleted={() => {
            setDeleting(false);
            notify("Projeto apagado.", "success");
            navigate("/projects", { replace: true });
          }}
        />
      )}
    </div>
  );
}
