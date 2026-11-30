import { FormEvent, useState } from "react";
import {
  ProjectActualCost,
  ProjectActualCostWrite,
  ProjectCosts,
  createActualCost,
  deleteActualCost,
  updateActualCost,
} from "../api/client";
import { Alert, Card, EmptyState, Modal } from "./ui";
import ActualCostDocumentsImport from "./ActualCostDocumentsImport";
import { errorDetail } from "../utils/errors";
import { eurInputValue, formatEur, parseEurInput } from "../utils/money";
import { formatDatePt } from "../utils/dates";

type Draft = Omit<ProjectActualCostWrite, "amount" | "document_date"> & { amount: string; document_date: string };

const EMPTY: Draft = { category: "", amount: "", document_date: "", supplier: "", document_number: "", description: "" };

function draftOf(cost: ProjectActualCost): Draft {
  return {
    category: cost.category,
    amount: eurInputValue(cost.amount),
    document_date: cost.document_date ?? "",
    supplier: cost.supplier,
    document_number: cost.document_number,
    description: cost.description,
  };
}

/** Custos reais da obra: compras/faturas registadas ao longo do projeto. */
export default function ProjectActualCosts({
  projectId,
  costs,
  onChanged,
}: {
  projectId: string;
  costs: ProjectCosts;
  onChanged: (costs: ProjectCosts) => void;
}) {
  const [editing, setEditing] = useState<{ id: string | null; draft: Draft } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const amount = editing ? parseEurInput(editing.draft.amount, { allowNegative: true }) : null;
  const amountInvalid = editing !== null && editing.draft.amount.trim() !== "" && (amount === undefined || Number(amount) === 0);
  const canSave = editing !== null && editing.draft.category !== "" && typeof amount === "string" && Number(amount) !== 0;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editing || !canSave || typeof amount !== "string") return;
    const body: ProjectActualCostWrite = {
      ...editing.draft,
      amount,
      document_date: editing.draft.document_date || null,
    };
    setBusy(true);
    setError(null);
    try {
      onChanged(editing.id ? await updateActualCost(projectId, editing.id, body) : await createActualCost(projectId, body));
      setEditing(null);
    } catch (reason) {
      setError(errorDetail(reason, "Não foi possível guardar o custo real."));
    } finally {
      setBusy(false);
    }
  }

  async function remove(cost: ProjectActualCost) {
    const what = [cost.supplier, cost.document_number].filter(Boolean).join(" · ") || cost.category_label;
    if (!window.confirm(`Apagar o custo real «${what}» (${formatEur(cost.amount)})?`)) return;
    setListError(null);
    try {
      onChanged(await deleteActualCost(projectId, cost.id));
    } catch (reason) {
      setListError(errorDetail(reason, "Não foi possível apagar o custo real."));
    }
  }

  const set = (changes: Partial<Draft>) => editing && setEditing({ ...editing, draft: { ...editing.draft, ...changes } });

  return (
    <Card
      title="Custos reais"
      icon="fileText"
      actions={
        costs.can_edit_actual && (
          <div className="project-costs__actions">
            <ActualCostDocumentsImport projectId={projectId} categories={costs.categories} onImported={onChanged} />
            <button type="button" className="btn btn--primary btn--sm" onClick={() => { setError(null); setEditing({ id: null, draft: EMPTY }); }}>
              Adicionar custo real
            </button>
          </div>
        )
      }
    >
      <p className="small muted project-costs__note">
        Compras e faturas da obra (valores sem IVA; notas de crédito com valor negativo). Somam na coluna «Custo real» acima.
      </p>
      {listError && <Alert tone="danger" title="Custo real não apagado">{listError}</Alert>}
      {costs.actual_costs.length === 0 ? (
        <EmptyState compact icon="fileText" title="Ainda sem custos reais" text="Registe aqui as compras à medida que vão sendo feitas." />
      ) : (
        <div className="table-wrap">
          <table className="table project-costs__table project-actual-costs">
            <thead>
              <tr>
                <th scope="col">Data</th>
                <th scope="col">Fornecedor</th>
                <th scope="col">Documento</th>
                <th scope="col">Categoria</th>
                <th scope="col">Descrição</th>
                <th scope="col" className="num">Valor</th>
                {costs.can_edit_actual && <th scope="col"><span className="sr-only">Ações</span></th>}
              </tr>
            </thead>
            <tbody>
              {costs.actual_costs.map((cost) => (
                <tr key={cost.id}>
                  <td>{cost.document_date ? formatDatePt(cost.document_date) : "—"}</td>
                  <td>{cost.supplier || "—"}</td>
                  <td>
                    {cost.document_number || "—"}
                    {cost.source === "documento" && (
                      <span className="project-actual-costs__doc" title={cost.file_name || undefined}>
                        PDF{cost.share_pct && Number(cost.share_pct) !== 100 ? ` · ${Number(cost.share_pct).toLocaleString("pt-PT")} %` : ""}
                      </span>
                    )}
                  </td>
                  <td>{cost.category_label}</td>
                  <td className="project-actual-costs__description">{cost.description || "—"}</td>
                  <td className={`num${Number(cost.amount) < 0 ? " text-danger" : ""}`}>{formatEur(cost.amount)}</td>
                  {costs.can_edit_actual && (
                    <td className="project-actual-costs__actions">
                      <button
                        type="button"
                        className="btn btn--sm btn--ghost"
                        aria-label={`Editar custo real ${cost.document_number || cost.supplier || cost.category_label}`}
                        onClick={() => { setError(null); setEditing({ id: cost.id, draft: draftOf(cost) }); }}
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        className="btn btn--sm btn--ghost text-danger"
                        aria-label={`Apagar custo real ${cost.document_number || cost.supplier || cost.category_label}`}
                        onClick={() => void remove(cost)}
                      >
                        Apagar
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" colSpan={5}>Total dos custos reais</th>
                <td className="num">{formatEur(costs.actual_cost_total)}</td>
                {costs.can_edit_actual && <td />}
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {editing && (
        <Modal
          title={editing.id ? "Editar custo real" : "Adicionar custo real"}
          onClose={() => !busy && setEditing(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setEditing(null)} disabled={busy}>
                Cancelar
              </button>
              <button type="submit" form="actual-cost-form" className="btn btn--primary" disabled={busy || !canSave}>
                {busy ? "A guardar…" : "Guardar"}
              </button>
            </>
          }
        >
          <form id="actual-cost-form" className="form-grid" onSubmit={(event) => void save(event)}>
            {error && (
              <div className="span-2">
                <Alert tone="danger">{error}</Alert>
              </div>
            )}
            <div className="field">
              <label htmlFor="ac-category">Categoria *</label>
              <select id="ac-category" className="select" required value={editing.draft.category} onChange={(e) => set({ category: e.target.value })}>
                <option value="">— escolher categoria —</option>
                {costs.categories.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label} ({c.code})
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ac-amount">Valor sem IVA (€) *</label>
              <input
                id="ac-amount"
                className="input"
                inputMode="decimal"
                required
                value={editing.draft.amount}
                aria-invalid={amountInvalid}
                onChange={(e) => set({ amount: e.target.value })}
              />
              {amountInvalid && <span className="small text-danger">Valor em euros, diferente de zero, até 2 casas decimais.</span>}
            </div>
            <div className="field">
              <label htmlFor="ac-supplier">Fornecedor</label>
              <input id="ac-supplier" className="input" maxLength={200} value={editing.draft.supplier} onChange={(e) => set({ supplier: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="ac-number">Nº da fatura / proforma</label>
              <input id="ac-number" className="input" maxLength={100} value={editing.draft.document_number} onChange={(e) => set({ document_number: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="ac-date">Data do documento</label>
              <input id="ac-date" type="date" className="input" value={editing.draft.document_date} onChange={(e) => set({ document_date: e.target.value })} />
            </div>
            <div className="field span-2">
              <label htmlFor="ac-description">Descrição</label>
              <textarea
                id="ac-description"
                className="textarea"
                rows={2}
                maxLength={2000}
                value={editing.draft.description}
                onChange={(e) => set({ description: e.target.value })}
              />
            </div>
          </form>
        </Modal>
      )}
    </Card>
  );
}
