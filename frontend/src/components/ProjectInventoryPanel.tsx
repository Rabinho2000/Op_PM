// Separador "Inventário" do projeto (fase 1 da revisão de usabilidade).
//
// Em vez de um botão genérico "Movimento" com 6 ações, cada material da obra
// é uma linha com o estado em linguagem simples e as ações que fazem sentido
// para ela. "Marcar como instalado" reserva o que faltar e consome num só
// passo (POST /inventory/install). O PM pode montar a lista de material
// (necessidades), e quando falta stock há um atalho para pedir material.
import { FormEvent, useMemo, useRef, useState } from "react";
import {
  createMaterialRequirement,
  collectProjectMaterial,
  deleteMaterialRequirement,
  deliverProjectMaterial,
  errorMessage,
  installProjectMaterial,
  InventoryItem,
  InventoryMovement,
  InventoryOwner,
  ProjectInventoryOperationCreate,
  ProjectInventorySummary,
  ProjectMaterialGroup,
  ProjectMaterialRequirement,
  releaseProjectMaterial,
  reserveProjectMaterial,
  returnProjectMaterial,
  reverseProjectMovement,
  setMaterialGroupNotApplicable,
  updateMaterialRequirement,
} from "../api/client";
import { formatDateTimePt } from "../utils/dates";
import { formatQuantity } from "../utils/quantities";
import Icon from "./Icon";
import { CreateMaterialRequestModal } from "./MaterialRequests";
import { useToast } from "./Toast";
import { Alert, Badge, Card, EmptyState, LoadingState, Modal, Tone } from "./ui";
import { useSession } from "../session/SessionContext";
import "./ProjectInventoryPanel.css";

// --- Linhas: necessidades + material na obra fora da lista ------------------

export interface MaterialRow {
  key: string;
  itemId: string;
  name: string;
  unit: string;
  requirement: ProjectMaterialRequirement | null;
  required: number | null;
  reserved: number;
  installed: number;
  onSite: number;
  missing: number;
  available: number | null;
  stockSufficient: boolean;
}

const num = (value: string | number | null | undefined) => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
};

export function buildMaterialRows(summary: ProjectInventorySummary, catalog: InventoryItem[]): MaterialRow[] {
  const byId = new Map(catalog.map((item) => [item.id, item]));
  const onSite = new Map(summary.on_site.map((o) => [o.item_id, o]));
  const rows: MaterialRow[] = summary.requirements.map((r) => {
    const item = byId.get(r.item_id);
    return {
      key: r.id,
      itemId: r.item_id,
      name: r.item_name ?? item?.name ?? "Artigo",
      unit: r.item_unit ?? item?.unit ?? "",
      requirement: r,
      required: num(r.quantity_required),
      reserved: num(r.reserved),
      installed: num(r.consumed),
      onSite: num(onSite.get(r.item_id)?.quantity),
      missing: num(r.missing),
      available: item ? num(item.available_stock) : null,
      stockSufficient: r.available_stock_sufficient,
    };
  });
  const listed = new Set(rows.map((r) => r.itemId));
  for (const o of summary.on_site) {
    if (listed.has(o.item_id) || num(o.quantity) <= 0) continue;
    const item = byId.get(o.item_id);
    rows.push({
      key: `site-${o.item_id}`,
      itemId: o.item_id,
      name: o.item_name ?? item?.name ?? "Artigo",
      unit: o.item_unit ?? item?.unit ?? "",
      requirement: null,
      required: null,
      reserved: 0,
      installed: 0,
      onSite: num(o.quantity),
      missing: 0,
      available: item ? num(item.available_stock) : null,
      stockSufficient: true,
    });
  }
  return rows;
}

export function rowStatus(row: MaterialRow): { label: string; tone: Tone; hint: string } {
  if (row.required !== null && row.installed >= row.required) {
    return { label: "Instalado", tone: "success", hint: "Todo o material necessário está instalado." };
  }
  if (row.missing > 0 && !row.stockSufficient) {
    return { label: "Falta material", tone: "danger", hint: "Não há stock suficiente no armazém. Peça o material." };
  }
  if (row.missing > 0) {
    return { label: "Por reservar", tone: "warning", hint: "Há stock no armazém: reserve para garantir o material." };
  }
  if (row.onSite > 0) {
    return { label: "Na obra", tone: "info", hint: "O material está na obra, por instalar." };
  }
  if (row.reserved > 0) {
    return { label: "Reservado no armazém", tone: "info", hint: "Guardado para esta obra, ainda no armazém." };
  }
  return { label: "Sem movimentos", tone: "neutral", hint: "" };
}

export function shortageCount(summary: ProjectInventorySummary | null): number {
  // Só o material a enviar (com grupo) conta: peças soltas não se pedem por obra.
  return summary
    ? summary.requirements.filter((r) => r.group_key && num(r.missing) > 0 && !r.available_stock_sufficient).length
    : 0;
}

/** Grupos do material a enviar ainda por definir (sem artigo e sem "Não se aplica"). */
export function undefinedGroups(summary: ProjectInventorySummary | null): ProjectMaterialGroup[] {
  if (!summary) return [];
  const used = new Set(summary.requirements.map((r) => r.group_key).filter(Boolean));
  return (summary.material_groups ?? []).filter((g) => !g.not_applicable && !used.has(g.key));
}

/** Número no separador: grupos por definir + materiais em falta no armazém. */
export function inventoryAttentionCount(summary: ProjectInventorySummary | null): number {
  return undefinedGroups(summary).length + shortageCount(summary);
}

// --- Histórico em frases ------------------------------------------------------

const MOVEMENT_SENTENCES: Record<string, string> = {
  reserva: "Reservou",
  liberta_reserva: "Cancelou a reserva de",
  consumo: "Instalou",
  devolucao: "Devolveu ao armazém",
  entrega: "Levou para a obra",
  recolha: "Recolheu da obra",
  entrada: "Deu entrada de",
  saida: "Deu saída de",
  ajuste: "Ajustou",
  transito_entrada: "Recebeu em trânsito",
  transito_saida: "Enviou em trânsito",
};

export function movementSentence(m: InventoryMovement, unit: string | undefined, original?: InventoryMovement): string {
  const qty = `${formatQuantity(m.quantity, unit)} ${unit ?? ""}`.trim();
  const item = m.item_name ?? "material";
  if (m.reversal_of_movement_id) {
    const what = original ? (MOVEMENT_SENTENCES[original.movement_type] ?? "Movimento").toLowerCase() : "um movimento";
    return `Anulou: ${what} ${qty} de ${item}`;
  }
  return `${MOVEMENT_SENTENCES[m.movement_type] ?? "Movimento"} ${qty} de ${item}`;
}

// --- Ações por linha ------------------------------------------------------------

type RowAction = "install" | "reserve" | "deliver" | "release" | "return" | "collect";

interface ActionConfig {
  title: string;
  explain: string;
  confirm: string;
  run: (projectId: string, payload: ProjectInventoryOperationCreate) => Promise<InventoryMovement>;
  defaultQty: (row: MaterialRow) => number;
  max?: (row: MaterialRow) => number;
  done: string;
}

const ACTIONS: Record<RowAction, ActionConfig> = {
  install: {
    title: "Marcar como instalado",
    explain: "Regista o material como instalado nesta obra. Se ainda não estiver reservado, a app reserva-o primeiro no armazém.",
    confirm: "Marcar instalado",
    run: installProjectMaterial,
    defaultQty: (r) => {
      const wanted = Math.max((r.required ?? r.onSite) - r.installed, 0) || r.onSite;
      return r.available !== null ? Math.min(wanted, r.reserved + Math.max(r.available, 0)) : wanted;
    },
    done: "Material marcado como instalado.",
  },
  reserve: {
    title: "Reservar no armazém",
    explain: "Guarda o material no armazém para esta obra, para não ser usado noutra.",
    confirm: "Reservar",
    run: reserveProjectMaterial,
    defaultQty: (r) => (r.available !== null ? Math.min(r.missing, Math.max(r.available, 0)) : r.missing),
    done: "Material reservado.",
  },
  deliver: {
    title: "Levar para a obra",
    explain: "Regista que o material foi levado para a obra. Não muda a reserva: serve para saber o que está fisicamente no local.",
    confirm: "Registar entrega",
    run: deliverProjectMaterial,
    defaultQty: (r) => Math.max(r.reserved - r.onSite, 0) || r.missing || 1,
    done: "Entrega na obra registada.",
  },
  release: {
    title: "Cancelar reserva",
    explain: "O material deixa de estar guardado para esta obra e volta a ficar disponível no armazém.",
    confirm: "Cancelar reserva",
    run: releaseProjectMaterial,
    defaultQty: (r) => r.reserved,
    max: (r) => r.reserved,
    done: "Reserva cancelada.",
  },
  return: {
    title: "Devolver ao armazém",
    explain: "Para material que tinha sido marcado como instalado mas sobrou e voltou ao armazém.",
    confirm: "Devolver",
    run: returnProjectMaterial,
    defaultQty: (r) => r.installed,
    max: (r) => r.installed,
    done: "Devolução registada.",
  },
  collect: {
    title: "Recolher da obra",
    explain: "Regista que material que estava na obra foi trazido de volta, sem ter sido instalado.",
    confirm: "Registar recolha",
    run: collectProjectMaterial,
    defaultQty: (r) => r.onSite,
    max: (r) => r.onSite,
    done: "Recolha registada.",
  },
};

function newKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function ActionModal({
  action,
  row,
  projectId,
  owner,
  onClose,
  onDone,
}: {
  action: RowAction;
  row: MaterialRow;
  projectId: string;
  owner: InventoryOwner;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const config = ACTIONS[action];
  const max = config.max?.(row);
  const [quantity, setQuantity] = useState(() => String(Math.max(config.defaultQty(row), 0) || ""));
  const [reference, setReference] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const key = useRef(newKey());

  async function submit(e: FormEvent) {
    e.preventDefault();
    const value = Number(quantity);
    if (!(value > 0)) {
      setError("Indique uma quantidade maior que zero.");
      return;
    }
    if (max !== undefined && value > max) {
      setError(`No máximo ${formatQuantity(max, row.unit)} ${row.unit}.`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await config.run(projectId, {
        item_id: row.itemId,
        quantity,
        reference: reference.trim() || undefined,
        owner,
        idempotency_key: key.current,
      });
      onDone(config.done);
    } catch (err) {
      setError(errorMessage(err, "Não foi possível registar."));
      key.current = newKey();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={`${config.title}: ${row.name}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" form="material-action-form" className="btn btn--primary" disabled={saving}>
            {saving ? "A guardar…" : config.confirm}
          </button>
        </>
      }
    >
      <p className="material-action__explain">{config.explain}</p>
      {error && <Alert tone="danger">{error}</Alert>}
      <form id="material-action-form" className="form-grid" onSubmit={submit}>
        <div className="field">
          <label htmlFor="material-action-qty">Quantidade ({row.unit})</label>
          <input
            id="material-action-qty"
            className="input"
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="material-action-ref">Nota (opcional)</label>
          <input id="material-action-ref" className="input" value={reference} maxLength={200} onChange={(e) => setReference(e.target.value)} placeholder="Ex.: guia de remessa" />
        </div>
      </form>
      <MaterialFigures row={row} />
    </Modal>
  );
}

function MaterialFigures({ row }: { row: MaterialRow }) {
  const q = (value: number) => `${formatQuantity(value, row.unit)} ${row.unit}`;
  return (
    <dl className="material-figures">
      {row.required !== null && (
        <div>
          <dt>Precisa</dt>
          <dd>{q(row.required)}</dd>
        </div>
      )}
      <div>
        <dt>Reservado</dt>
        <dd>{q(row.reserved)}</dd>
      </div>
      <div>
        <dt>Na obra</dt>
        <dd>{q(row.onSite)}</dd>
      </div>
      <div>
        <dt>Instalado</dt>
        <dd>{q(row.installed)}</dd>
      </div>
      {row.available !== null && (
        <div>
          <dt>Livre no armazém</dt>
          <dd>{q(row.available)}</dd>
        </div>
      )}
    </dl>
  );
}

// --- Adicionar material / alterar quantidade -------------------------------------

function normalize(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt");
}

// Mesma chave do servidor para categorias: sem acentos, minúsculas, só letras e números.
function categoryKey(text: string): string {
  return normalize(text).replace(/[^\p{L}\p{N}]/gu, "");
}

function AddMaterialModal({
  projectId,
  owner,
  catalog,
  rows,
  editing,
  group,
  onClose,
  onDone,
}: {
  projectId: string;
  owner: InventoryOwner;
  catalog: InventoryItem[];
  rows: MaterialRow[];
  editing: MaterialRow | null;
  group: ProjectMaterialGroup | null;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<InventoryItem | null>(() =>
    editing ? catalog.find((i) => i.id === editing.itemId) ?? null : null
  );
  const [quantity, setQuantity] = useState(editing?.required ? String(editing.required) : "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Só artigos do grupo escolhido (peças elétricas soltas nunca aparecem).
  const groupItems = useMemo(() => {
    const keys = new Set((group?.categories ?? []).map(categoryKey));
    return catalog.filter((i) => i.is_active && keys.has(categoryKey(i.category ?? "")));
  }, [catalog, group]);

  const results = useMemo(() => {
    const q = normalize(query.trim());
    if (!q) return groupItems.slice(0, 8);
    return groupItems
      .filter((i) => normalize([i.name, i.sku, i.manufacturer, i.model].filter(Boolean).join(" ")).includes(q))
      .slice(0, 8);
  }, [groupItems, query]);

  const existing = selected ? rows.find((r) => r.itemId === selected.id && r.requirement) : undefined;
  const target = editing ?? existing ?? null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!selected && !editing) {
      setError("Pesquise e escolha o material.");
      return;
    }
    if (!(Number(quantity) > 0)) {
      setError("Indique a quantidade necessária.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (target?.requirement) {
        await updateMaterialRequirement(projectId, target.requirement.id, { quantity_required: quantity });
        onDone("Quantidade atualizada.");
      } else if (selected) {
        await createMaterialRequirement(projectId, { item_id: selected.id, quantity_required: quantity }, owner);
        onDone("Material adicionado à lista.");
      }
    } catch (err) {
      setError(errorMessage(err, "Não foi possível guardar."));
    } finally {
      setSaving(false);
    }
  }

  const unit = selected?.unit ?? editing?.unit ?? "";

  return (
    <Modal
      title={editing ? `Quantidade necessária: ${editing.name}` : `Escolher ${group?.label ?? "material"}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" form="add-material-form" className="btn btn--primary" disabled={saving}>
            {saving ? "A guardar…" : target ? "Guardar quantidade" : "Adicionar"}
          </button>
        </>
      }
    >
      {error && <Alert tone="danger">{error}</Alert>}
      <form id="add-material-form" onSubmit={submit} className="add-material">
        {!editing && (
          <div className="field">
            <label htmlFor="add-material-search">Material</label>
            {selected ? (
              <div className="add-material__chosen">
                <span>
                  <strong>{selected.name}</strong>
                  <span className="muted"> · {selected.sku} · livre no armazém {formatQuantity(selected.available_stock, selected.unit)} {selected.unit}</span>
                </span>
                <button type="button" className="btn btn--sm btn--ghost" onClick={() => setSelected(null)}>
                  Trocar
                </button>
              </div>
            ) : (
              <>
                <input
                  id="add-material-search"
                  className="input"
                  type="search"
                  autoComplete="off"
                  placeholder="Pesquise pelo nome, referência ou fabricante"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {groupItems.length === 0 ? (
                  <p className="muted small add-material__empty">
                    Ainda não há artigos de {group?.label ?? "este grupo"} no catálogo. Peça ao Chefe de Operações para os criar na
                    página Inventário, na categoria {group?.categories.join(" ou ") ?? ""}.
                  </p>
                ) : (
                  <ul className="add-material__results" aria-label="Resultados">
                    {results.length === 0 && <li className="muted add-material__empty">Nenhum artigo encontrado.</li>}
                    {results.map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setSelected(item);
                            const already = rows.find((r) => r.itemId === item.id && r.requirement);
                            if (already?.required) setQuantity(String(already.required));
                          }}
                        >
                          <span className="add-material__name">{item.name}</span>
                          <span className="muted small">
                            {item.sku} · livre {formatQuantity(item.available_stock, item.unit)} {item.unit}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
        )}
        {existing && !editing && <Alert tone="info">Este material já está na lista. Pode alterar a quantidade necessária.</Alert>}
        <div className="field">
          <label htmlFor="add-material-qty">Quantidade necessária{unit ? ` (${unit})` : ""}</label>
          <input
            id="add-material-qty"
            className="input"
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
          />
        </div>
      </form>
    </Modal>
  );
}

// --- Anular movimento -------------------------------------------------------------

function ReverseMovementModal({ sentence, onClose, onConfirm }: { sentence: string; onClose: () => void; onConfirm: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const value = reason.trim();
    if (!value) {
      setError("Indique porque está a anular.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onConfirm(value);
    } catch (err) {
      setError(errorMessage(err, "Não foi possível anular."));
      setSaving(false);
    }
  }

  return (
    <Modal
      title="Anular registo"
      onClose={saving ? () => undefined : onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancelar
          </button>
          <button type="submit" form="reverse-movement-form" className="btn btn--primary" disabled={saving}>
            {saving ? "A anular…" : "Anular registo"}
          </button>
        </>
      }
    >
      <p>
        Vai anular: <strong>{sentence}</strong>. O registo original fica no histórico, com a anulação ao lado.
      </p>
      {error && <Alert tone="danger">{error}</Alert>}
      <form id="reverse-movement-form" onSubmit={submit}>
        <div className="field">
          <label htmlFor="reverse-movement-reason">Motivo</label>
          <input id="reverse-movement-reason" className="input" value={reason} maxLength={220} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: registado por engano" disabled={saving} />
        </div>
      </form>
    </Modal>
  );
}

// --- Painel -----------------------------------------------------------------------

export default function ProjectInventoryPanel({
  projectId,
  projectName,
  owner,
  summary,
  loading,
  catalog,
  catalogReady,
  onChanged,
}: {
  projectId: string;
  projectName: string;
  owner: InventoryOwner;
  summary: ProjectInventorySummary | null;
  loading: boolean;
  catalog: InventoryItem[];
  catalogReady: boolean;
  // Devolve false quando o refresh falhou (os dados mostrados ficam os últimos conhecidos).
  onChanged: () => Promise<boolean | void> | void;
}) {
  const { can } = useSession();
  const { notify } = useToast();
  const canAllocate = can("inventory.allocate_project");
  const canConsume = can("inventory.consume_project");
  const canRelease = can("inventory.release_project");
  const canDeliver = can("inventory.deliver_project");
  const canCollect = can("inventory.collect_project");
  const canReverse = can("inventory.reverse_project");
  const canManageList = can("inventory.manage_requirements");
  const canRequest = can("material_request.create");
  const canInstall = canAllocate && canConsume;

  const [action, setAction] = useState<{ action: RowAction; row: MaterialRow } | null>(null);
  const [adding, setAdding] = useState<{ group: ProjectMaterialGroup | null; editing: MaterialRow | null } | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [reversing, setReversing] = useState<{ movement: InventoryMovement; sentence: string } | null>(null);
  const [showAllHistory, setShowAllHistory] = useState(false);
  // Anulações feitas nesta vista: escondem o botão mesmo que o refresh falhe.
  const [reversedLocal, setReversedLocal] = useState<Set<string>>(() => new Set());

  const rows = useMemo(() => (summary ? buildMaterialRows(summary, catalog) : []), [summary, catalog]);
  const shortages = rows.filter((r) => r.requirement?.group_key && r.missing > 0 && !r.stockSufficient);
  const unitOf = (itemId: string) => catalog.find((i) => i.id === itemId)?.unit;

  async function refreshAfter(message: string) {
    const ok = await onChanged();
    if (ok === false) notify(`${message} Não foi possível atualizar os dados: tente novamente.`, "error");
    else notify(message, "success");
  }

  async function finish(message: string) {
    setAction(null);
    setAdding(null);
    await refreshAfter(message);
  }

  async function removeFromList(row: MaterialRow) {
    if (!row.requirement) return;
    if (!window.confirm(`Tirar ${row.name} da lista de material desta obra?`)) return;
    try {
      await deleteMaterialRequirement(projectId, row.requirement.id);
      await finish("Material retirado da lista.");
    } catch (err) {
      notify(errorMessage(err, "Não foi possível tirar da lista."), "error");
    }
  }

  const groups = summary?.material_groups ?? [];
  const groupKeys = new Set(groups.map((g) => g.key));
  const rowsByGroup = new Map<string, MaterialRow[]>();
  const otherRows: MaterialRow[] = [];
  for (const row of rows) {
    const key = row.requirement?.group_key ?? null;
    if (key && groupKeys.has(key)) rowsByGroup.set(key, [...(rowsByGroup.get(key) ?? []), row]);
    else otherRows.push(row);
  }
  const definedCount = groups.filter((g) => g.not_applicable || rowsByGroup.has(g.key)).length;

  async function toggleNotApplicable(group: ProjectMaterialGroup, value: boolean) {
    try {
      await setMaterialGroupNotApplicable(projectId, group.key, value);
      await refreshAfter(value ? `${group.label}: não se aplica a esta obra.` : `${group.label} volta a estar por definir.`);
    } catch (err) {
      notify(errorMessage(err, "Não foi possível guardar."), "error");
    }
  }

  function renderRow(row: MaterialRow) {
    const status = rowStatus(row);
    const q = (value: number) => `${formatQuantity(value, row.unit)} ${row.unit}`;
    const pct = row.required ? Math.min(100, Math.round((row.installed / row.required) * 100)) : null;
    const toInstall = row.required !== null ? row.required - row.installed : row.onSite;
    // Sem nada reservado e sem stock livre, instalar daria erro: primeiro é preciso pedir material.
    const installable = row.reserved > 0 || (row.available ?? 0) > 0;
    const more: { label: string; run: () => void }[] = [];
    if (canDeliver) more.push({ label: "Levar para a obra", run: () => setAction({ action: "deliver", row }) });
    if (canRelease && row.reserved > 0) more.push({ label: "Cancelar reserva", run: () => setAction({ action: "release", row }) });
    if (canCollect && row.onSite > 0) more.push({ label: "Recolher da obra", run: () => setAction({ action: "collect", row }) });
    if (canConsume && row.installed > 0) more.push({ label: "Devolver ao armazém", run: () => setAction({ action: "return", row }) });
    if (canManageList && row.requirement) {
      more.push({ label: "Alterar quantidade necessária", run: () => setAdding({ group: null, editing: row }) });
      if (row.reserved === 0 && row.installed === 0) more.push({ label: "Tirar da lista", run: () => void removeFromList(row) });
    }
    return (
      <li key={row.key} className="material-row">
        <div className="material-row__main">
          <div className="material-row__title">
            <strong>{row.name}</strong>
            <Badge tone={status.tone}>{status.label}</Badge>
            {row.requirement === null && <span className="muted small">fora da lista</span>}
          </div>
          <div className="material-row__figures">
            {row.required !== null && <span>Instalado <strong>{q(row.installed)}</strong> de {q(row.required)}</span>}
            {row.reserved > 0 && <span>Reservado {q(row.reserved)}</span>}
            {row.onSite > 0 && <span>Na obra {q(row.onSite)}</span>}
            {row.missing > 0 && <span className={row.stockSufficient ? "" : "material-row__missing"}>Por reservar {q(row.missing)}</span>}
          </div>
          {pct !== null && (
            <div className="material-row__bar" role="progressbar" aria-label={`Instalado em ${row.name}`} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <span style={{ width: `${pct}%` }} />
            </div>
          )}
          {status.hint && <div className="muted small">{status.hint}</div>}
        </div>
        <div className="material-row__actions">
          {canAllocate && row.missing > 0 && row.stockSufficient && (
            <button type="button" className="btn btn--sm" onClick={() => setAction({ action: "reserve", row })} aria-label={`Reservar ${row.name}`}>
              Reservar
            </button>
          )}
          {canInstall && toInstall > 0 && installable && (
            <button type="button" className="btn btn--sm btn--primary" onClick={() => setAction({ action: "install", row })} aria-label={`Marcar ${row.name} como instalado`}>
              <Icon name="check" size={14} /> Marcar instalado
            </button>
          )}
          {more.length > 0 && (
            <details className="material-row__more">
              <summary className="btn btn--sm btn--ghost" aria-label={`Mais ações para ${row.name}`}>
                Mais
              </summary>
              <div className="material-row__menu" role="menu">
                {more.map((m) => (
                  <button
                    key={m.label}
                    type="button"
                    role="menuitem"
                    onClick={(e) => {
                      (e.currentTarget.closest("details") as HTMLDetailsElement | null)?.removeAttribute("open");
                      m.run();
                    }}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </details>
          )}
        </div>
      </li>
    );
  }

  if (summary === null) {
    return (
      <Card title="Material da obra" icon="database">
        {loading ? <LoadingState rows={3} /> : <EmptyState compact icon="database" title="Dados de inventário indisponíveis." />}
      </Card>
    );
  }

  const movements = summary.reservations;
  const reversedIds = new Set([...reversedLocal, ...(movements.map((m) => m.reversal_of_movement_id).filter(Boolean) as string[])]);
  const visibleMovements = showAllHistory ? movements : movements.slice(0, 8);

  return (
    <div className="project-inventory">
      {shortages.length > 0 && (
        <Alert
          tone="warning"
          title={shortages.length === 1 ? "Falta 1 material no armazém" : `Faltam ${shortages.length} materiais no armazém`}
          action={
            canRequest ? (
              <button type="button" className="btn btn--sm btn--primary" onClick={() => setRequesting(true)}>
                Pedir material
              </button>
            ) : undefined
          }
        >
          {shortages.map((r) => r.name).join(", ")}
        </Alert>
      )}

      <Card
        title="Material a enviar para a obra"
        icon="database"
        actions={
          groups.length > 0 ? (
            <span className="muted small">
              {definedCount} de {groups.length} definidos
            </span>
          ) : undefined
        }
      >
        <div className="material-groups">
          {groups.map((group) => {
            const groupRows = rowsByGroup.get(group.key) ?? [];
            const isChild = group.parent !== null;
            return (
              <section key={group.key} className={`material-group${isChild ? " material-group--child" : ""}`} aria-label={group.label}>
                <div className="material-group__head">
                  <h3>{group.label}</h3>
                  {groupRows.length === 0 && group.not_applicable && <Badge tone="neutral">Não se aplica</Badge>}
                  {groupRows.length === 0 && !group.not_applicable && <Badge tone="warning">Por definir</Badge>}
                  {canManageList && (
                    <span className="material-group__actions">
                      {groupRows.length === 0 && group.not_applicable ? (
                        <button
                          type="button"
                          className="btn btn--sm btn--ghost"
                          onClick={() => void toggleNotApplicable(group, false)}
                          aria-label={`Desfazer: ${group.label} não se aplica`}
                        >
                          Desfazer
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="btn btn--sm"
                            disabled={!catalogReady}
                            onClick={() => setAdding({ group, editing: null })}
                            aria-label={groupRows.length ? `Juntar outro artigo a ${group.label}` : `Escolher ${group.label}`}
                          >
                            <Icon name="plus" size={14} /> {groupRows.length ? "Outro artigo" : "Escolher artigo"}
                          </button>
                          {groupRows.length === 0 && (
                            <button
                              type="button"
                              className="btn btn--sm btn--ghost"
                              onClick={() => void toggleNotApplicable(group, true)}
                              aria-label={`${group.label} não se aplica`}
                            >
                              Não se aplica
                            </button>
                          )}
                        </>
                      )}
                    </span>
                  )}
                </div>
                {groupRows.length > 0 && <ul className="material-rows">{groupRows.map(renderRow)}</ul>}
              </section>
            );
          })}
          {otherRows.length > 0 && (
            <section className="material-group" aria-label="Outro material registado">
              <div className="material-group__head">
                <h3>Outro material registado</h3>
              </div>
              <p className="muted small material-group__note">
                Peças soltas que já estavam associadas a esta obra. O material elétrico não se envia em peças separadas: vai no Quadro FV.
              </p>
              <ul className="material-rows">{otherRows.map(renderRow)}</ul>
            </section>
          )}
          {groups.length === 0 && otherRows.length === 0 && (
            <EmptyState compact icon="database" title="Ainda não há material na lista desta obra." />
          )}
        </div>
      </Card>

      <Card title="O que aconteceu" icon="history">
        {movements.length === 0 ? (
          <EmptyState compact icon="history" title="Ainda não há registos de material nesta obra." />
        ) : (
          <>
            <ul className="material-history">
              {visibleMovements.map((m) => {
                const original = m.reversal_of_movement_id ? movements.find((o) => o.id === m.reversal_of_movement_id) : undefined;
                const sentence = movementSentence(m, unitOf(m.item_id), original);
                const reversible = canReverse && !m.reversal_of_movement_id && !reversedIds.has(m.id);
                return (
                  <li key={m.id} className={reversedIds.has(m.id) ? "is-reversed" : undefined}>
                    <div>
                      <span>{sentence}</span>
                      <span className="muted small">
                        {formatDateTimePt(m.created_at)}
                        {m.reference ? ` · ${m.reference}` : ""}
                        {reversedIds.has(m.id) ? " · anulado" : ""}
                      </span>
                    </div>
                    {reversible && (
                      <button type="button" className="btn btn--sm btn--ghost" onClick={() => setReversing({ movement: m, sentence })} aria-label={`Anular: ${sentence}`}>
                        Anular
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
            {movements.length > 8 && (
              <button type="button" className="btn btn--sm btn--ghost" onClick={() => setShowAllHistory((v) => !v)}>
                {showAllHistory ? "Ver menos" : `Ver todos (${movements.length})`}
              </button>
            )}
          </>
        )}
      </Card>

      {action && (
        <ActionModal
          action={action.action}
          row={action.row}
          projectId={projectId}
          owner={owner}
          onClose={() => setAction(null)}
          onDone={(message) => void finish(message)}
        />
      )}
      {adding && (
        <AddMaterialModal
          projectId={projectId}
          owner={owner}
          catalog={catalog}
          rows={rows}
          editing={adding.editing}
          group={adding.group}
          onClose={() => setAdding(null)}
          onDone={(message) => void finish(message)}
        />
      )}
      {requesting && (
        <CreateMaterialRequestModal
          supplierId={null}
          supplierName={null}
          projects={[{ id: projectId, name: projectName }]}
          initialProjectId={projectId}
          initialLines={shortages.map((r) => {
            const toOrder = r.missing - Math.max(r.available ?? 0, 0);
            return { item_id: r.itemId, description: "", quantity: String(toOrder > 0 ? toOrder : r.missing) };
          })}
          onClose={() => setRequesting(false)}
          onDone={() => {
            setRequesting(false);
            notify("Pedido de material criado como rascunho. O Chefe de Operações trata do envio ao fornecedor.", "success");
          }}
        />
      )}
      {reversing && (
        <ReverseMovementModal
          sentence={reversing.sentence}
          onClose={() => setReversing(null)}
          onConfirm={async (reason) => {
            await reverseProjectMovement(projectId, reversing.movement.id, reason);
            const id = reversing.movement.id;
            setReversedLocal((current) => new Set(current).add(id));
            setReversing(null);
            await refreshAfter("Registo anulado. O original ficou no histórico.");
          }}
        />
      )}
    </div>
  );
}
