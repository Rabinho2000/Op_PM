import { ChangeEvent, FormEvent, useRef, useState } from "react";
import { ContractTermsPreview, PaymentTermsUpdate, ProjectCosts, previewContractTerms, updatePaymentTerms } from "../api/client";
import { Alert, Badge, Card, EmptyState } from "./ui";
import { errorDetail } from "../utils/errors";
import { formatEur } from "../utils/money";
import { formatDateTimePt } from "../utils/dates";

const CODES = ["adjudicacao", "entrada_obra", "fim_obra", "pos_entrega", "certificado_final"] as const;
const LABELS: Record<(typeof CODES)[number], string> = {
  adjudicacao: "Adjudicação",
  entrada_obra: "Entrada de Obra",
  fim_obra: "Fim de Obra",
  pos_entrega: "30 dias após entrega",
  certificado_final: "Certificado final",
};

type Draft = Record<(typeof CODES)[number], string>;

const CONTRACT_STATUS: Record<ContractTermsPreview["status"], { tone: "success" | "warning" | "danger"; text: string }> = {
  ok: { tone: "success", text: "Lido do contrato: confirme e guarde." },
  verificar: { tone: "warning", text: "Lido do contrato com avisos: confirme as % antes de guardar." },
  sem_texto: { tone: "danger", text: "O PDF não tem texto (digitalizado): preencha as % à mão." },
  sem_clausula: { tone: "danger", text: "Não foi encontrada a cláusula de pagamento: preencha as % à mão." },
};

function pctInput(value: string | number | undefined): string {
  return value !== undefined && Number(value) ? String(Number(value)).replace(".", ",") : "";
}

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
  const [contract, setContract] = useState<ContractTermsPreview | null>(null);
  const [usePrice, setUsePrice] = useState(false);
  const [reading, setReading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  function startEditing() {
    const current = Object.fromEntries(
      CODES.map((code) => [code, pctInput(terms?.milestones.find((m) => m.code === code)?.pct)]),
    ) as Draft;
    setDraft(current);
    setContract(null);
    setError(null);
  }

  function cancel() {
    setDraft(null);
    setContract(null);
    setError(null);
  }

  async function readContract(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setReading(true);
    setError(null);
    try {
      const preview = await previewContractTerms(projectId, file);
      const found = preview.parcels.length > 0;
      setContract(preview);
      setDraft(
        Object.fromEntries(
          CODES.map((code) => [
            code,
            found ? pctInput(preview.milestones[code]) : pctInput(terms?.milestones.find((m) => m.code === code)?.pct),
          ]),
        ) as Draft,
      );
      const priceDiffers = preview.price !== null && (preview.current_sale_price === null || Number(preview.price) !== Number(preview.current_sale_price));
      setUsePrice(priceDiffers && preview.current_sale_price === null);
    } catch (reason) {
      if (!draft) startEditing();
      setError(errorDetail(reason, "Não foi possível ler o contrato."));
    } finally {
      setReading(false);
    }
  }

  const values = draft ? CODES.map((code) => parsePct(draft[code])) : [];
  const invalid = values.some((v) => v === null);
  const total = values.reduce<number>((acc, v) => acc + (v ?? 0), 0);
  const canSave = draft !== null && !invalid && Math.abs(total - 100) < 0.001;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || !canSave) return;
    const body = Object.fromEntries(CODES.map((code, i) => [`${code}_pct`, (values[i] ?? 0).toFixed(2)])) as unknown as PaymentTermsUpdate;
    if (contract && contract.parcels.length > 0) {
      body.source = "contrato";
      body.file_name = contract.file_name;
      if (usePrice && contract.price) body.sale_price = contract.price;
    }
    setBusy(true);
    setError(null);
    try {
      onChanged(await updatePaymentTerms(projectId, body));
      setDraft(null);
      setContract(null);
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
        costs.can_edit && (
          <div className="payment-terms__actions">
            <input
              ref={fileInput}
              type="file"
              accept=".pdf,application/pdf"
              hidden
              data-testid="contract-input"
              onChange={(event) => void readContract(event)}
            />
            <button type="button" className="btn btn--sm" disabled={reading || busy} onClick={() => fileInput.current?.click()}>
              {reading ? "A ler contrato…" : "Ler do contrato (PDF)"}
            </button>
            {!draft && (
              <button type="button" className="btn btn--sm" onClick={startEditing}>
                {terms ? "Editar %" : "Definir %"}
              </button>
            )}
          </div>
        )
      }
    >
      <p className="small muted project-costs__note">
        Percentagem do preço de venda faturada em cada marco, conforme o contrato de prestação de serviços
        (pasta da obra: 1 - Contracts / 1 - Prestação de Serviços). «Ler do contrato» lê o PDF original (não o
        digitalizado/assinado) e preenche as % para confirmar.
      </p>
      {draft ? (
        <form id="payment-terms-form" onSubmit={(event) => void save(event)}>
          {error && <Alert tone="danger" title="Atenção">{error}</Alert>}
          {contract && (
            <Alert tone={CONTRACT_STATUS[contract.status].tone} title={contract.file_name}>
              <p>{CONTRACT_STATUS[contract.status].text}</p>
              {contract.parcels.length > 0 && (
                <ul className="payment-terms__parcels">
                  {contract.parcels.map((p) => (
                    <li key={p.letter}>
                      <strong>{p.letter}) {pctText(p.pct)}</strong> → {p.milestone_label ?? "sem marco"}
                      <span className="small muted"> — {p.text.split(",")[0]}</span>
                    </li>
                  ))}
                </ul>
              )}
              {contract.messages.map((m) => (
                <p key={m} className="small">{m}</p>
              ))}
              {contract.price && (
                <label className="payment-terms__price">
                  <input type="checkbox" checked={usePrice} onChange={(e) => setUsePrice(e.target.checked)} />{" "}
                  Usar o preço do contrato como preço de venda: <strong>{formatEur(contract.price)}</strong>
                  {contract.current_sale_price !== null && (
                    <span className="small muted"> (atual: {formatEur(contract.current_sale_price)})</span>
                  )}
                </label>
              )}
            </Alert>
          )}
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
            <button type="button" className="btn" onClick={cancel} disabled={busy}>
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
