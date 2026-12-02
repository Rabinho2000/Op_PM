import { FormEvent, useState } from "react";
import { ProjectCosts as ProjectCostsData, updateProjectCosts } from "../api/client";
import { Alert, Card } from "./ui";
import { errorDetail } from "../utils/errors";
import { eurInputValue, formatEur, parseEurInput } from "../utils/money";
import { formatDateTimePt } from "../utils/dates";
import FinancialExcelImport from "./FinancialExcelImport";
import ProjectActualCosts from "./ProjectActualCosts";
import ProjectPaymentTerms from "./ProjectPaymentTerms";

type Draft = { categories: Record<string, string>; sale_price: string };

function draftOf(costs: ProjectCostsData): Draft {
  return {
    categories: Object.fromEntries(costs.categories.map((c) => [c.code, eurInputValue(c.amount)])),
    sale_price: eurInputValue(costs.sale_price),
  };
}

function percent(part: string | null, whole: string | null): string {
  if (part === null || whole === null || Number(whole) === 0) return "";
  return `${((Number(part) / Number(whole)) * 100).toLocaleString("pt-PT", { maximumFractionDigits: 1 })} %`;
}

/** Real − esperado (positivo = acima do esperado). Vazio sem custo real. */
function deviation(expected: string | null, actual: string | null): { text: string; over: boolean } | null {
  if (actual === null) return null;
  const diff = Number(actual) - Number(expected ?? 0);
  const text = `${diff > 0 ? "+" : ""}${formatEur(diff.toFixed(2))}`;
  return { text, over: diff > 0.005 };
}

function sourceNote(costs: ProjectCostsData): string {
  const sources = new Set(
    [...costs.categories.map((c) => c.source), costs.sale_price_source].filter((s): s is string => s !== null),
  );
  if (sources.size === 0) return "Custo esperado por categoria do Financial e preço de venda ao cliente.";
  if (sources.size === 1 && sources.has("financial")) return "Valores importados do Excel do Financial.";
  if (sources.size === 1) return "Valores escritos à mão no Op_PM.";
  return "Valores do Excel do Financial, com alguns escritos à mão (marcados com «à mão»).";
}

/** Resumo para o topo da obra: custo esperado, preço de venda e margem. */
export function ProjectCostsSummary({ costs }: { costs: ProjectCostsData }) {
  return (
    <dl className="cost-summary" aria-label="Resumo financeiro">
      <div>
        <dt>Preço de venda</dt>
        <dd>{formatEur(costs.sale_price)}</dd>
      </div>
      <div>
        <dt>Custo esperado</dt>
        <dd>{formatEur(costs.expected_cost_total)}</dd>
      </div>
      <div>
        <dt>Custo real até agora</dt>
        <dd
          className={
            costs.actual_cost_total !== null && costs.expected_cost_total !== null &&
            Number(costs.actual_cost_total) > Number(costs.expected_cost_total)
              ? "text-danger"
              : undefined
          }
        >
          {formatEur(costs.actual_cost_total)}
          {costs.actual_cost_total !== null && costs.expected_cost_total !== null && (
            <span className="cost-summary__pct">{percent(costs.actual_cost_total, costs.expected_cost_total)} do esperado</span>
          )}
        </dd>
      </div>
      <div>
        <dt>Margem esperada</dt>
        <dd className={costs.expected_margin !== null && Number(costs.expected_margin) < 0 ? "text-danger" : undefined}>
          {formatEur(costs.expected_margin)}
          {costs.expected_margin_pct !== null && (
            <span className="cost-summary__pct">{Number(costs.expected_margin_pct).toLocaleString("pt-PT")} %</span>
          )}
        </dd>
      </div>
    </dl>
  );
}

/** Separador Custos: custo esperado por categoria do Financial e preço de venda. */
export default function ProjectCosts({
  projectId,
  projectName,
  costs,
  error,
  onChanged,
}: {
  projectId: string;
  projectName: string;
  costs: ProjectCostsData | null;
  error: string | null;
  onChanged: (costs: ProjectCostsData) => void;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  if (error) return <Alert tone="danger" title="Custos indisponíveis">{error}</Alert>;
  if (!costs) return <p className="muted small">A carregar custos…</p>;

  const editing = draft !== null;
  const invalid = new Set<string>();
  if (draft) {
    for (const [code, text] of Object.entries(draft.categories)) if (parseEurInput(text) === undefined) invalid.add(code);
    if (parseEurInput(draft.sale_price) === undefined) invalid.add("sale_price");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || !costs || invalid.size > 0) return;
    const categories: Record<string, string | null> = {};
    for (const category of costs.categories) {
      const next = parseEurInput(draft.categories[category.code] ?? "") ?? null;
      const before = category.amount === null ? null : Number(category.amount).toFixed(2);
      if (next !== before) categories[category.code] = next;
    }
    const nextSale = parseEurInput(draft.sale_price) ?? null;
    const beforeSale = costs.sale_price === null ? null : Number(costs.sale_price).toFixed(2);
    const changes = {
      ...(Object.keys(categories).length > 0 ? { categories } : {}),
      ...(nextSale !== beforeSale ? { sale_price: nextSale } : {}),
    };
    if (Object.keys(changes).length === 0) {
      setDraft(null);
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      onChanged(await updateProjectCosts(projectId, changes));
      setDraft(null);
    } catch (reason) {
      setSaveError(errorDetail(reason, "Não foi possível guardar os custos."));
    } finally {
      setSaving(false);
    }
  }

  const empty = costs.expected_cost_total === null && costs.sale_price === null;

  return (
    <div className="project-costs-page">
    <form className="project-costs" onSubmit={(event) => void save(event)}>
      <Card
        title="Custos do projeto"
        icon="barChart"
        actions={
          costs.can_edit &&
          (editing ? (
            <div className="project-costs__actions">
              <button type="button" className="btn btn--sm" onClick={() => setDraft(null)} disabled={saving}>
                Cancelar
              </button>
              <button type="submit" className="btn btn--primary btn--sm" disabled={saving || invalid.size > 0}>
                {saving ? "A guardar…" : "Guardar"}
              </button>
            </div>
          ) : (
            <div className="project-costs__actions">
              <FinancialExcelImport projectId={projectId} projectName={projectName} onImported={onChanged} />
              <button type="button" className="btn btn--sm" onClick={() => setDraft(draftOf(costs))}>
                Editar à mão
              </button>
            </div>
          ))
        }
      >
        <ProjectCostsSummary costs={costs} />
        {editing && (
          <div className="field project-costs__sale">
            <label htmlFor="cost-sale-price">Preço de venda ao cliente (€, sem IVA)</label>
            <input
              id="cost-sale-price"
              className="input"
              inputMode="decimal"
              value={draft.sale_price}
              aria-invalid={invalid.has("sale_price")}
              onChange={(event) => setDraft({ ...draft, sale_price: event.target.value })}
            />
          </div>
        )}
        <p className="small muted project-costs__note">
          {sourceNote(costs)}
          {empty && !editing && " Ainda sem valores nesta obra: importe o Excel do Financial (2 - Financials / 1 - Financial Excel na pasta da obra)."}
          {costs.updated_at && ` Última alteração ${formatDateTimePt(costs.updated_at)}${costs.updated_by ? ` por ${costs.updated_by}` : ""}.`}
        </p>
        <div className="table-wrap">
          <table className="table project-costs__table">
            <thead>
              <tr>
                <th scope="col">Categoria</th>
                <th scope="col" className="num">Custo esperado</th>
                <th scope="col" className="num">Custo real</th>
                <th scope="col" className="num">Diferença</th>
                <th scope="col" className="num">% gasto</th>
              </tr>
            </thead>
            <tbody>
              {costs.categories.map((category) => (
                <tr key={category.code}>
                  <th scope="row">
                    <span className="project-costs__label">{category.label}</span>
                    <span className="project-costs__code">{category.code}</span>
                  </th>
                  <td className="num">
                    {editing ? (
                      <input
                        className="input input--sm project-costs__input"
                        inputMode="decimal"
                        aria-label={`Custo esperado: ${category.label}`}
                        aria-invalid={invalid.has(category.code)}
                        value={draft.categories[category.code] ?? ""}
                        onChange={(event) =>
                          setDraft({ ...draft, categories: { ...draft.categories, [category.code]: event.target.value } })
                        }
                      />
                    ) : (
                      <>
                        {formatEur(category.amount)}
                        {category.source === "manual" && costs.categories.some((c) => c.source === "financial") && (
                          <span className="project-costs__manual">à mão</span>
                        )}
                      </>
                    )}
                  </td>
                  <td className="num">{category.actual_amount === null ? "—" : formatEur(category.actual_amount)}</td>
                  {(() => {
                    const dev = deviation(category.amount, category.actual_amount);
                    return <td className={`num${dev?.over ? " text-danger" : " muted"}`}>{dev?.text ?? ""}</td>;
                  })()}
                  <td className="num muted">{percent(category.actual_amount, category.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                <td className="num">{formatEur(costs.expected_cost_total)}</td>
                <td className="num">{formatEur(costs.actual_cost_total)}</td>
                {(() => {
                  const dev = deviation(costs.expected_cost_total, costs.actual_cost_total);
                  return <td className={`num${dev?.over ? " text-danger" : ""}`}>{dev?.text ?? ""}</td>;
                })()}
                <td className="num">{percent(costs.actual_cost_total, costs.expected_cost_total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        {invalid.size > 0 && (
          <p className="small text-danger" role="alert">
            Valores em euros, não negativos, com até 2 casas decimais (ex.: 12 500,40).
          </p>
        )}
        {saveError && <Alert tone="danger" title="Custos não guardados">{saveError}</Alert>}
      </Card>
    </form>
    <ProjectPaymentTerms projectId={projectId} costs={costs} onChanged={onChanged} />
    <ProjectActualCosts projectId={projectId} costs={costs} onChanged={onChanged} />
    </div>
  );
}
