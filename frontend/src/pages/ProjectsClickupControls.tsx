import { ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  changeProjectStatus,
  Installer,
  ProcessCheckpoint,
  setListCheckpointSubtasksDone,
  updateProjectWorkPlan,
  LifecycleStatus,
  PaymentMilestoneCode,
  Person,
  Project,
  setProjectPaymentState,
  updateProject,
  updateProjectLicensingData,
} from "../api/client";
import { formatDatePt } from "../utils/dates";
import { createPortal } from "react-dom";
import { EntityColorButton, EntityColorModal } from "../components/EntityColors";
import { useToast } from "../components/Toast";
import { EntityColorTarget, entityStyle, useEntityColor } from "../theme/entityColors";
import { errorDetail } from "../utils/errors";
import {
  EMPTY_PAYMENTS,
  projectMilestones,
  NEXT_PAYMENT_STATE,
  PAYMENT_STATE_CHANGE,
  PAYMENT_STATE_LABELS,
  PaymentState,
  paymentFlags,
} from "../utils/payments";
import "./ProjectsClickupView.css";
import { LIFECYCLE_STATUS_TONES, PAYMENT_MILESTONE_LABELS } from "../utils/labels";

// Controlos rápidos da vista «ClickUp»: estado, PM e marcos de pagamento.
// Cada um só aparece como editável quando o servidor o autoriza para aquele
// projeto (can_change_status, editable_fields, can_edit_payments) — e o
// servidor volta a validar cada pedido.

export function toneOf(status: string | null): string {
  return (status && LIFECYCLE_STATUS_TONES[status]) || "neutral";
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0][0] ?? "";
  const last = parts.length > 1 ? parts[parts.length - 1][0] ?? "" : "";
  return (first + last).toUpperCase();
}

const AVATAR_HUES = 8;
export function avatarHue(name: string): number {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % AVATAR_HUES;
}

export function Avatar({ name, label, personId }: { name: string | null; label?: string; personId?: string | null }) {
  const color = useEntityColor("person", personId, name);
  if (!name) return <span className="cu-avatar cu-avatar--empty" title="Sem PM" aria-label={label ?? "Sem PM"} role="img" />;
  return (
    <span className={`cu-avatar ${color ? "entity-colored" : `cu-avatar--h${avatarHue(name)}`}`} style={entityStyle(color)} title={name} aria-label={label ?? `PM: ${name}`} role="img">
      {initials(name)}
    </span>
  );
}

/**
 * Painel flutuante ancorado a um botão. Usa `position: fixed` para não ser
 * cortado pelo contentor da tabela (que faz scroll horizontal); fecha com
 * Escape, clique fora, scroll ou redimensionamento.
 */
export function Popover({
  anchor,
  label,
  onClose,
  children,
}: {
  anchor: HTMLElement;
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    const rect = anchor.getBoundingClientRect();
    const panel = ref.current?.getBoundingClientRect();
    const width = panel?.width ?? 240;
    const height = panel?.height ?? 0;
    const margin = 8;
    let top = rect.bottom + 4;
    if (height && top + height > window.innerHeight - margin) top = Math.max(margin, rect.top - height - 4);
    const left = Math.min(Math.max(margin, rect.left), window.innerWidth - width - margin);
    setPosition({ top, left });
  }, [anchor]);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!ref.current?.contains(target) && !anchor.contains(target)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        anchor.focus();
      }
    };
    const onViewportChange = (event: Event) => {
      if (event.type === "scroll" && ref.current?.contains(event.target as Node)) return;
      onClose();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onViewportChange, true);
    window.addEventListener("resize", onViewportChange);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange);
    };
  }, [anchor, onClose]);

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("input, [aria-checked='true'], button")?.focus();
  }, []);

  return (
    <div
      ref={ref}
      className="cu-popover"
      role="dialog"
      aria-label={label}
      style={position ? { top: position.top, left: position.left } : { visibility: "hidden" }}
    >
      {children}
    </div>
  );
}

/** Navegação por setas entre as opções de um painel. */
export function onOptionKeyDown(event: React.KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const options = [...(event.currentTarget.closest(".cu-popover")?.querySelectorAll<HTMLElement>(".cu-option") ?? [])];
  const index = options.indexOf(event.target as HTMLElement);
  const next = options[index + (event.key === "ArrowDown" ? 1 : -1)];
  if (next) {
    event.preventDefault();
    next.focus();
  }
}

// --- Estado ---------------------------------------------------------------

export function StatusDot({
  project,
  statuses,
  fallbackLabel,
  onChanged,
}: {
  project: Project;
  statuses: LifecycleStatus[];
  fallbackLabel: string;
  onChanged: (project: Project) => void;
}) {
  const { notify } = useToast();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const label = statuses.find((s) => s.code === project.lifecycle_status)?.label ?? fallbackLabel;

  if (!project.can_change_status) {
    return <span className="cu-dot" title={label} aria-hidden="true" />;
  }

  async function choose(code: string) {
    if (code === project.lifecycle_status) {
      setAnchor(null);
      return;
    }
    setSaving(code);
    try {
      const result = await changeProjectStatus(project.id, code);
      onChanged(result.project);
      notify(result.warning ?? "Estado do projeto atualizado.", result.warning ? "info" : "success");
      setAnchor(null);
    } catch (reason) {
      notify(errorDetail(reason, "Não foi possível alterar o estado."), "error");
    } finally {
      setSaving(null);
    }
  }

  return (
    <>
      <button
        type="button"
        className="cu-dot cu-dot--button"
        title={`Estado: ${label} — clique para alterar`}
        aria-label={`Alterar estado de ${project.name} (atual: ${label})`}
        aria-haspopup="dialog"
        aria-expanded={anchor !== null}
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
      />
      {anchor && (
        <Popover anchor={anchor} label={`Estado de ${project.name}`} onClose={() => setAnchor(null)}>
          <div className="cu-popover__title">Estado</div>
          <div role="radiogroup" aria-label="Estado do projeto" onKeyDown={onOptionKeyDown}>
            {statuses.map((status) => {
              const current = status.code === project.lifecycle_status;
              return (
                <button
                  key={status.code}
                  type="button"
                  role="radio"
                  aria-checked={current}
                  className={`cu-option cu-tone-${toneOf(status.code)}`}
                  disabled={saving !== null}
                  onClick={() => void choose(status.code)}
                >
                  <span className="cu-dot" aria-hidden="true" />
                  <span className="cu-option__label">{status.label}</span>
                  {saving === status.code ? <span className="cu-option__meta">a guardar…</span> : current && <span className="cu-check" aria-hidden="true">✓</span>}
                </button>
              );
            })}
          </div>
        </Popover>
      )}
    </>
  );
}

// --- PM -------------------------------------------------------------------

export function PmPicker({
  project,
  people,
  onChanged,
}: {
  project: Project;
  people: Person[];
  onChanged: (project: Project) => void;
}) {
  const { notify } = useToast();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [coloring, setColoring] = useState<EntityColorTarget | null>(null);
  const canEdit = project.editable_fields.includes("pm_person_id");

  const options = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase("pt-PT");
    return people
      .filter((person) => person.is_active || person.id === project.pm_person_id)
      .filter((person) => !needle || person.display_name.toLocaleLowerCase("pt-PT").includes(needle))
      .sort((a, b) => a.display_name.localeCompare(b.display_name, "pt-PT"));
  }, [people, query, project.pm_person_id]);

  if (!canEdit) return <Avatar name={project.pm_display_name} personId={project.pm_person_id} />;

  async function choose(personId: string | null) {
    if (personId === project.pm_person_id) {
      setAnchor(null);
      return;
    }
    setSaving(true);
    try {
      const updated = await updateProject(project.id, { pm_person_id: personId } as Partial<Project>);
      onChanged(updated);
      notify(personId ? "PM atualizado." : "PM removido do projeto.", "success");
      setAnchor(null);
    } catch (reason) {
      notify(errorDetail(reason, "Não foi possível atualizar o PM."), "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="cu-avatar-button"
        title={project.pm_display_name ? `PM: ${project.pm_display_name} — clique para alterar` : "Sem PM — clique para atribuir"}
        aria-label={`Alterar PM de ${project.name} (atual: ${project.pm_display_name ?? "sem PM"})`}
        aria-haspopup="dialog"
        aria-expanded={anchor !== null}
        onClick={(event) => {
          setQuery("");
          setAnchor(anchor ? null : event.currentTarget);
        }}
      >
        <Avatar name={project.pm_display_name} personId={project.pm_person_id} label="" />
      </button>
      {anchor && (
        <Popover anchor={anchor} label={`PM de ${project.name}`} onClose={() => setAnchor(null)}>
          <div className="cu-popover__title">Responsável (PM)</div>
          <input
            className="input cu-popover__search"
            type="search"
            placeholder="Procurar pessoa…"
            aria-label="Procurar PM"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                anchor.ownerDocument.querySelector<HTMLElement>(".cu-popover .cu-option")?.focus();
              }
            }}
          />
          <div className="cu-popover__list" role="radiogroup" aria-label="PM do projeto" onKeyDown={onOptionKeyDown}>
            {options.map((person) => {
              const current = person.id === project.pm_person_id;
              return (
                <div key={person.id} className="cu-option-row" role="presentation">
                <button
                  type="button"
                  role="radio"
                  aria-checked={current}
                  className="cu-option"
                  disabled={saving}
                  onClick={() => void choose(person.id)}
                >
                  <Avatar name={person.display_name} personId={person.id} label="" />
                  <span className="cu-option__label">
                    {person.display_name}
                    {!person.is_active && <span className="cu-option__meta"> (inativo)</span>}
                  </span>
                  {current && <span className="cu-check" aria-hidden="true">✓</span>}
                </button>
                <EntityColorButton
                  compact
                  kind="person"
                  id={person.id}
                  name={person.display_name}
                  onOpen={(target) => {
                    setAnchor(null);
                    setColoring(target);
                  }}
                />
                </div>
              );
            })}
            {options.length === 0 && <p className="cu-popover__empty">Nenhuma pessoa encontrada.</p>}
          </div>
          {project.pm_person_id && (
            <button type="button" className="cu-option cu-option--danger" disabled={saving} onClick={() => void choose(null)}>
              <span className="cu-avatar cu-avatar--empty" aria-hidden="true" />
              <span className="cu-option__label">Remover PM</span>
            </button>
          )}
        </Popover>
      )}
      {coloring && createPortal(<EntityColorModal target={coloring} onClose={() => setColoring(null)} />, document.body)}
    </>
  );
}

// --- Pagamentos -----------------------------------------------------------
// Estados e ciclo de cliques em utils/payments.ts.

// Nomes das fases de pagamento na etiqueta flutuante (por ordem).
const PAYMENT_PHASE_NAMES: Record<PaymentMilestoneCode, string> = {
  adjudicacao: "Adjudicação",
  entrada_obra: "Entrada em obra",
  fim_obra: "Fim de obra",
  pos_entrega: "30 dias após entrega",
  certificado_final: "Certificado final",
};

export function PaymentDots({ project, onChanged }: { project: Project; onChanged: (project: Project) => void }) {
  const { notify } = useToast();
  const [busy, setBusy] = useState<PaymentMilestoneCode | null>(null);
  const received = project.payments ?? EMPTY_PAYMENTS;
  const invoiced = project.payment_invoices ?? EMPTY_PAYMENTS;
  const canEdit = (project.can_edit_list_payments ?? project.can_edit_payments) === true;

  const stateOf = (milestone: PaymentMilestoneCode): PaymentState =>
    received[milestone] ? "received" : invoiced[milestone] ? "invoiced" : "none";

  const withState = (milestone: PaymentMilestoneCode, flags: { invoiced: boolean; received: boolean }): Project => ({
    ...project,
    payments: { ...received, [milestone]: flags.received },
    payment_invoices: { ...invoiced, [milestone]: flags.invoiced },
  });

  async function advance(milestone: PaymentMilestoneCode) {
    if (busy) return;
    const previous = stateOf(milestone);
    const next = NEXT_PAYMENT_STATE[previous];
    setBusy(milestone);
    // Otimista: mostra já o novo estado e repõe se o servidor recusar.
    onChanged(withState(milestone, paymentFlags(next)));
    try {
      const saved = await setProjectPaymentState(project.id, milestone, PAYMENT_STATE_CHANGE[next]);
      onChanged(withState(milestone, { invoiced: saved.invoiced, received: saved.received }));
    } catch (reason) {
      onChanged(withState(milestone, paymentFlags(previous)));
      notify(errorDetail(reason, "Não foi possível guardar o marco de pagamento."), "error");
    } finally {
      setBusy(null);
    }
  }

  const [tip, setTip] = useState<{ milestone: PaymentMilestoneCode; left: number; top: number } | null>(null);
  const showTip = (milestone: PaymentMilestoneCode, element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    setTip({ milestone, left: rect.left + rect.width / 2, top: rect.top });
  };
  const tipHandlers = (milestone: PaymentMilestoneCode) => ({
    onMouseEnter: (event: React.MouseEvent<HTMLElement>) => showTip(milestone, event.currentTarget),
    onMouseLeave: () => setTip(null),
    onFocus: (event: React.FocusEvent<HTMLElement>) => showTip(milestone, event.currentTarget),
    onBlur: () => setTip(null),
  });

  return (
    <span className="cu-pay" role={canEdit ? "group" : undefined} aria-label={canEdit ? `Pagamentos de ${project.name}` : undefined}>
      {projectMilestones(project).map((milestone) => {
        const state = stateOf(milestone);
        const label = `${PAYMENT_MILESTONE_LABELS[milestone]}: ${PAYMENT_STATE_LABELS[state]}`;
        const className = `cu-pay__dot cu-pay__dot--${state}${busy === milestone ? " cu-pay__dot--busy" : ""}`;
        const content = state === "received" ? "✓" : "";
        return canEdit ? (
          <button
            key={milestone}
            type="button"
            className={className}
            aria-label={label}
            disabled={busy !== null}
            onClick={() => void advance(milestone)}
            {...tipHandlers(milestone)}
          >
            {content}
          </button>
        ) : (
          <span key={milestone} className={className} role="img" aria-label={label} {...tipHandlers(milestone)}>
            {content}
          </span>
        );
      })}
      {tip && (
        // Etiqueta flutuante (position: fixed, para não ser cortada pela tabela).
        <span className="cu-pay-tip" role="tooltip" style={{ left: tip.left, top: tip.top }}>
          <strong>
            {projectMilestones(project).indexOf(tip.milestone) + 1}. {PAYMENT_PHASE_NAMES[tip.milestone]}
          </strong>
          <span>{PAYMENT_STATE_LABELS[stateOf(tip.milestone)]}</span>
          {canEdit && <span className="cu-pay-tip__hint">Clique para passar a «{PAYMENT_STATE_LABELS[NEXT_PAYMENT_STATE[stateOf(tip.milestone)]]}»</span>}
        </span>
      )}
    </span>
  );
}

// --- Caixas de etapas-chave -------------------------------------------------
// Espelham etapas do processo: marcar a caixa marca a etapa inteira, e uma
// etapa fechada no processo aparece aqui marcada (o servidor é a fonte única).

export function CheckpointBox({
  project,
  checkpoint,
  onChanged,
}: {
  project: Project;
  checkpoint: ProcessCheckpoint;
  onChanged: (project: Project) => void;
}) {
  const { notify } = useToast();
  const [busy, setBusy] = useState(false);
  const value = project.process_checkpoints?.[checkpoint.key] ?? null;
  const unmapped = checkpoint.stage_id === null || value === null;
  const canEdit = (project.can_edit_list_checkpoints ?? project.can_update_process) === true && !unmapped;
  const label = `${checkpoint.label} — ${project.name}`;

  const withValue = (next: boolean, percent?: number): Project => ({
    ...project,
    process_checkpoints: { ...(project.process_checkpoints ?? {}), [checkpoint.key]: next },
    ...(percent === undefined ? {} : { workflow_progress_percent: percent }),
  });

  async function toggle(next: boolean) {
    if (!checkpoint.stage_id || busy) return;
    setBusy(true);
    onChanged(withValue(next));
    try {
      const process = await setListCheckpointSubtasksDone(project.id, checkpoint.stage_id, next);
      onChanged(withValue(next, "summary" in process ? process.summary.percent : undefined));
    } catch (reason) {
      onChanged(withValue(!next));
      notify(errorDetail(reason, `Não foi possível atualizar «${checkpoint.label}».`), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <input
      type="checkbox"
      className="cu-check-box"
      aria-label={label}
      title={
        unmapped
          ? `${checkpoint.label}: sem etapa correspondente no processo`
          : `${checkpoint.label}${checkpoint.stage_title ? ` (etapa «${checkpoint.stage_title}»)` : ""}`
      }
      checked={value === true}
      disabled={!canEdit || busy}
      onChange={(event) => void toggle(event.target.checked)}
    />
  );
}

// Certificado provisório da DGEG: a caixa espelha a data em Dados de
// licenciamento (marcar = data de hoje; desmarcar = apaga a data). Com a
// obra entregue ao cliente, o Financeiro é avisado de que pode faturar o
// certificado final.
function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function ProvisionalCertificateBox({ project, onChanged }: { project: Project; onChanged: (project: Project) => void }) {
  const { notify } = useToast();
  const [busy, setBusy] = useState(false);
  const value = project.provisional_certificate_date ?? null;
  const canEdit = (project.can_edit_list_provisional_certificate ?? project.can_edit_licensing_data) === true;

  async function toggle(next: boolean) {
    if (busy) return;
    const date = next ? todayIso() : null;
    if (!next && !window.confirm(`Apagar a data do certificado provisório (${formatDatePt(value)}) de «${project.name}»?`)) return;
    setBusy(true);
    onChanged({ ...project, provisional_certificate_date: date });
    try {
      const data = await updateProjectLicensingData(project.id, { provisional_certificate_date: date });
      onChanged({ ...project, provisional_certificate_date: data.provisional_certificate_date ?? null });
    } catch (reason) {
      onChanged({ ...project, provisional_certificate_date: value });
      notify(errorDetail(reason, "Não foi possível atualizar o certificado provisório."), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <input
      type="checkbox"
      className="cu-check-box"
      aria-label={`Certificado provisório DGEG — ${project.name}`}
      title={value ? `Certificado provisório DGEG: ${formatDatePt(value)}` : "Certificado provisório DGEG: sem data"}
      checked={value !== null}
      disabled={!canEdit || busy}
      onChange={(event) => void toggle(event.target.checked)}
    />
  );
}

// --- Empresa instaladora ----------------------------------------------------

export function InstallerTag({ name, id }: { name: string; id?: string | null }) {
  const color = useEntityColor("installer", id, name);
  return (
    <span className={`cu-company ${color ? "entity-colored" : `cu-company--h${avatarHue(name)}`}`} style={entityStyle(color)} title={name}>
      {name}
    </span>
  );
}

function InstallerSwatch({ installer }: { installer: Installer }) {
  const color = useEntityColor("installer", installer.id);
  return <span className={`cu-swatch ${color ? "entity-colored" : `cu-avatar--h${avatarHue(installer.name)}`}`} style={entityStyle(color)} aria-hidden="true" />;
}

export function InstallerPicker({
  project,
  installers,
  onChanged,
}: {
  project: Project;
  installers: Installer[];
  onChanged: (project: Project) => void;
}) {
  const { notify } = useToast();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [coloring, setColoring] = useState<EntityColorTarget | null>(null);

  const options = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase("pt-PT");
    return installers
      .filter((installer) => installer.is_active || installer.id === project.installer_id)
      .filter((installer) => !needle || installer.name.toLocaleLowerCase("pt-PT").includes(needle))
      .sort((a, b) => a.name.localeCompare(b.name, "pt-PT"));
  }, [installers, query, project.installer_id]);

  const current = project.installer_name ? <InstallerTag name={project.installer_name} id={project.installer_id} /> : <span className="cu-muted">–</span>;
  if ((project.can_set_installer ?? project.can_plan_work) !== true) return current;

  async function choose(installerId: string | null) {
    if (installerId === project.installer_id) {
      setAnchor(null);
      return;
    }
    setSaving(true);
    try {
      // A equipa pertence ao instalador: ao trocar de empresa, a equipa fica por definir.
      const updated = await updateProjectWorkPlan(project.id, { installer_id: installerId, installer_team_id: null });
      onChanged(updated);
      notify(installerId ? "Instalador atualizado." : "Instalador removido do projeto.", "success");
      setAnchor(null);
    } catch (reason) {
      notify(errorDetail(reason, "Não foi possível atualizar o instalador."), "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="cu-company-button"
        aria-label={`Alterar instalador de ${project.name} (atual: ${project.installer_name ?? "sem instalador"})`}
        aria-haspopup="dialog"
        aria-expanded={anchor !== null}
        title="Clique para alterar o instalador"
        onClick={(event) => {
          setQuery("");
          setAnchor(anchor ? null : event.currentTarget);
        }}
      >
        {project.installer_name ? <InstallerTag name={project.installer_name} id={project.installer_id} /> : <span className="cu-company cu-company--empty">+ Instalador</span>}
      </button>
      {anchor && (
        <Popover anchor={anchor} label={`Instalador de ${project.name}`} onClose={() => setAnchor(null)}>
          <div className="cu-popover__title">Empresa instaladora</div>
          <input
            className="input cu-popover__search"
            type="search"
            placeholder="Procurar instalador…"
            aria-label="Procurar instalador"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="cu-popover__list" role="radiogroup" aria-label="Instalador do projeto" onKeyDown={onOptionKeyDown}>
            {options.map((installer) => {
              const selected = installer.id === project.installer_id;
              return (
                <div key={installer.id} className="cu-option-row" role="presentation">
                <button
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className="cu-option"
                  disabled={saving}
                  onClick={() => void choose(installer.id)}
                >
                  <InstallerSwatch installer={installer} />
                  <span className="cu-option__label">
                    {installer.name}
                    {!installer.is_active && <span className="cu-option__meta"> (inativo)</span>}
                  </span>
                  {selected && <span className="cu-check" aria-hidden="true">✓</span>}
                </button>
                <EntityColorButton
                  compact
                  kind="installer"
                  id={installer.id}
                  name={installer.name}
                  onOpen={(target) => {
                    setAnchor(null);
                    setColoring(target);
                  }}
                />
                </div>
              );
            })}
            {options.length === 0 && <p className="cu-popover__empty">Nenhum instalador encontrado.</p>}
          </div>
          {project.installer_id && (
            <button type="button" className="cu-option cu-option--danger" disabled={saving} onClick={() => void choose(null)}>
              <span className="cu-swatch cu-swatch--empty" aria-hidden="true" />
              <span className="cu-option__label">Remover instalador</span>
            </button>
          )}
        </Popover>
      )}
      {coloring && createPortal(<EntityColorModal target={coloring} onClose={() => setColoring(null)} />, document.body)}
    </>
  );
}
