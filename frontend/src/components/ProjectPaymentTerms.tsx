import { FormEvent, useState } from "react";
import { PaymentTermsUpdate, ProjectCosts, updatePaymentTerms } from "../api/client";
import { Alert, Badge, Card, EmptyState } from "./ui";
import { errorDetail } from "../utils/errors";
import { formatEur } from "../utils/money";
import { formatDateTimePt } from "../utils/dates";

const CODES = ["adjudicacao", "entrada_obra", "fim_obra", "certificado_final"] as const;
const LABELS: Record<(typeof CODES)[number], string> = {
  adjudicacao: "Adjudicação",
  entrada_obra: "Entrada de Obra",
  fim_obra: "Fim de Obra",
  certificado_final: "Certificado final",
};

type Draft = Record<(typeof CODES)[number], string>;

function parsePct(text: string): number | null {
  const cleaned = text.replace(/[\s%]/g, "").replace(",", ".");
  if (cleaned === "") return 0;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return value <= 100 ? value : null;
}

function pctText(value: string | number): string {
  return `${Number(value).toLocaleString("pt-PT", { maximumFractionDigits: 2 })} %`;
}

/** Faturação por marco: % do preço de venda faturada em cada marco, conforme o contrato. */
export default function ProjectPaymentTerms({
  projectId,
  costs,
  onChanged,
}: {
  projectId: string;
  costs: ProjectCosts;
  onChanged: (costs: ProjectCosts) => void;
}) {
  const terms = costs.payment_terms ?? null;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function startEditing() {
    const current = Object.fromEntries(
      CODES.map((code) => {
        const pct = terms?.milestones.find((m) => m.code === code)?.pct;
        return [code, pct ? String(Number(pct)).replace(".", ",") : ""];
      }),
    ) as Draft;
    setDraft(current);
    setError(null);
  }

  const values = draft ? CODES.map((code) => parsePct(draft[code])) : [];
  const invalid = values.some((v) => v === null);
  const total = values.reduce<number>((acc, v) => acc + (v ?? 0), 0);
  const canSave = draft !== null && !invalid && Math.abs(total - 100) < 0.001;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || !canSave) return;
    const body = Object.fromEntries(CODES.map((code, i) => [`${code}_pct`, (values[i] ?? 0).toFixed(2)])) as unknown as PaymentTermsUpdate;
    setBusy(true);
    setError(null);
    try {
      onChanged(await updatePaymentTerms(projectId, body));
      setDraft(null);
    } catch (reason) {
      setError(errorDetail(reason, "Não foi possível guardar a faturação por marco."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title="Faturação por marco"
      icon="receipt"
      actions={
        costs.can_edit && !draft && (
          <button type="button" className="btn btn--sm" onClick={startEditing}>
            {terms ? "Editar %" : "Definir %"}
          </button>
        )
      }
    >
      <p className="small muted project-costs__note">
        Percentagem do preço de venda faturada em cada marco, conforme o contrato de prestação de serviços
        (pasta da obra: 1 - Contracts / 1 - Prestação de Serviços).
      </p>
      {draft ? (
        <form id="payment-terms-form" onSubmit={(event) => void save(event)}>
          {error && <Alert tone="danger" title="Não guardado">{error}</Alert>}
          <div className="payment-terms__fields">
            {CODES.map((code, i) => (
              <div className="field" key={code}>
                <label htmlFor={`terms-${code}`}>{LABELS[code]} (%)</label>
                <input
                  id={`terms-${code}`}
                  className="input"
                  inputMode="decimal"
                  value={draft[code]}
                  aria-invalid={values[i] === null}
                  onChange={(e) => setDraft({ ...draft, [code]: e.target.value })}
                />
              </div>
            ))}
          </div>
          <p className={`small ${Math.abs(total - 100) < 0.001 ? "muted" : "text-danger"}`} role="status">
            Total: {pctText(total)}
            {Math.abs(total - 100) >= 0.001 && " — tem de somar 100 %."}
          </p>
          <div className="project-costs__actions">
            <button type="button" className="btn" onClick={() => setDraft(null)} disabled={busy}>
              Cancelar
            </button>
            <button type="submit" className="btn btn--primary" disabled={busy || !canSave}>
              {busy ? "A guardar…" : "Guardar"}
            </button>
          </div>
        </form>
      ) : !terms ? (
        <EmptyState
          compact
          icon="receipt"
          title="Ainda sem % por marco"
          text="Defina-as a partir do contrato para a página Faturação mostrar os valores desta obra."
        />
      ) : (
        <div className="table-wrap">
          <table className="table project-costs__table">
            <thead>
              <tr>
                <th scope="col">Marco</th>
                <th scope="col" className="num">%</th>
                <th scope="col" className="num">Valor</th>
                <th scope="col">Estado</th>
              </tr>
            </thead>
            <tbody>
              {terms.milestones.map((m) => (
                <tr key={m.code}>
                  <th scope="row">{m.label}</th>
                  <td className="num">{pctText(m.pct)}</td>
                  <td className="num">{formatEur(m.amount)}</td>
                  <td>
                    {m.received ? (
                      <Badge tone="success">Pago</Badge>
                    ) : m.invoiced ? (
                      <Badge tone="warning">Fatura emitida</Badge>
                    ) : m.invoiced === false ? (
                      <Badge tone="neutral">Por faturar</Badge>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                <td className="num">{pctText(terms.total_pct)}</td>
                <td className="num">{formatEur(costs.sale_price)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
          {terms.updated_at && (
            <p className="small muted project-costs__note">
              {terms.source === "contrato" && terms.file_name ? `Lido do contrato ${terms.file_name}. ` : ""}
              Atualizado {formatDateTimePt(terms.updated_at)}
              {terms.updated_by ? ` por ${terms.updated_by}` : ""}.
            </p>
          )}
        </div>
      )}
    </Card>
  );
}
