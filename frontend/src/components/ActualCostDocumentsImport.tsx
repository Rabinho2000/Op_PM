import { ChangeEvent, useRef, useState } from "react";
import {
  ActualCostDocumentItem,
  ActualCostDocumentPreview,
  ProjectCostCategory,
  ProjectCosts,
  importActualCostDocuments,
  previewActualCostDocuments,
} from "../api/client";
import { Alert, Badge, Modal, Tone } from "./ui";
import { errorDetail } from "../utils/errors";
import { eurInputValue, formatEur, parseEurInput } from "../utils/money";

const STATUS: Record<string, { label: string; tone: Tone }> = {
  ok: { label: "Lido", tone: "success" },
  verificar: { label: "Verificar", tone: "warning" },
  sem_texto: { label: "Sem texto (digitalizado)", tone: "danger" },
  sem_total: { label: "Sem total", tone: "neutral" },
  erro: { label: "Não lido", tone: "danger" },
};

// Um ficheiro por pedido: cada um fica abaixo do limite de envio do servidor.
const MAX_FILE_BYTES = 15 * 1024 * 1024;

type Row = {
  preview: ActualCostDocumentPreview;
  include: boolean;
  category: string;
  net: string;
  vat: string;
  total: string;
  share: string;
  date: string;
  supplier: string;
  nif: string;
  number: string;
  description: string;
};

function rowOf(preview: ActualCostDocumentPreview): Row {
  const readable = preview.status === "ok" || preview.status === "verificar";
  return {
    preview,
    include: readable && !preview.duplicate,
    category: preview.suggested_category ?? "",
    net: preview.net ? eurInputValue(preview.net) : "",
    vat: preview.vat ? eurInputValue(preview.vat) : "",
    total: preview.total ? eurInputValue(preview.total) : "",
    share: "100",
    date: preview.document_date ?? "",
    supplier: preview.supplier ?? "",
    nif: preview.supplier_nif ?? "",
    number: preview.document_number ?? "",
    description: preview.kind ? `${preview.kind} ${preview.document_number ?? ""}`.trim() : "",
  };
}

function shareOf(row: Row): number | null {
  const value = Number(row.share.replace(",", "."));
  return Number.isFinite(value) && value > 0 && value <= 100 ? value : null;
}

/** O que conta para a obra: sem IVA × %. `null` se falta algo. */
function appliedOf(row: Row): string | null {
  const net = parseEurInput(row.net, { allowNegative: true });
  const share = shareOf(row);
  if (typeof net !== "string" || Number(net) === 0 || share === null) return null;
  return ((Number(net) * share) / 100).toFixed(2);
}

function rowProblem(row: Row): string | null {
  if (!row.category) return "Escolha a categoria.";
  const net = parseEurInput(row.net, { allowNegative: true });
  if (typeof net !== "string" || Number(net) === 0) return "Indique o valor sem IVA.";
  if (row.vat.trim() && parseEurInput(row.vat) === undefined) return "IVA inválido.";
  if (row.total.trim() && parseEurInput(row.total, { allowNegative: true }) === undefined) return "Total inválido.";
  if (shareOf(row) === null) return "A % tem de estar entre 0 e 100.";
  return null;
}

function itemOf(row: Row): ActualCostDocumentItem {
  const vat = parseEurInput(row.vat);
  const total = parseEurInput(row.total, { allowNegative: true });
  return {
    reference: row.preview.reference,
    file_name: row.preview.file_name,
    category: row.category,
    net: parseEurInput(row.net, { allowNegative: true }) as string,
    vat: typeof vat === "string" ? vat : null,
    total: typeof total === "string" ? total : null,
    share_pct: String(shareOf(row)),
    document_date: row.date || null,
    supplier: row.supplier.trim(),
    supplier_nif: row.nif.trim(),
    document_number: row.number.trim(),
    description: row.description.trim(),
  };
}

/** "Importar faturas (PDF)": lê os documentos, deixa rever/corrigir e só grava ao confirmar. */
export default function ActualCostDocumentsImport({
  projectId,
  categories,
  onImported,
}: {
  projectId: string;
  categories: ProjectCostCategory[];
  onImported: (costs: ProjectCosts) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function close() {
    setRows(null);
    setError(null);
    setProgress(null);
    if (input.current) input.current.value = "";
  }

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    if (files.length === 0) return;
    setRows([]);
    setError(null);
    const read: Row[] = [];
    const failures: string[] = [];
    for (const [index, file] of files.entries()) {
      setProgress(`A ler ${index + 1} de ${files.length}: ${file.name}`);
      if (file.size > MAX_FILE_BYTES) {
        failures.push(`${file.name}: excede 15 MB.`);
        continue;
      }
      try {
        const [preview] = await previewActualCostDocuments(projectId, [file]);
        if (preview) read.push(rowOf(preview));
      } catch (reason) {
        failures.push(`${file.name}: ${errorDetail(reason, "não foi possível ler.")}`);
      }
      setRows([...read]);
    }
    setProgress(null);
    if (failures.length) setError(failures.join(" "));
  }

  const update = (index: number, changes: Partial<Row>) =>
    setRows((current) => current && current.map((row, i) => (i === index ? { ...row, ...changes } : row)));

  const chosen = (rows ?? []).filter((row) => row.include);
  const problems = chosen.map(rowProblem).filter(Boolean);
  const totalApplied = chosen.reduce((sum, row) => sum + Number(appliedOf(row) ?? 0), 0);

  async function confirm() {
    if (!rows || chosen.length === 0 || problems.length) return;
    setSaving(true);
    setError(null);
    try {
      onImported(await importActualCostDocuments(projectId, chosen.map(itemOf)));
      close();
    } catch (reason) {
      setError(errorDetail(reason, "Não foi possível registar os documentos."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <input
        ref={input}
        type="file"
        accept=".pdf,application/pdf"
        multiple
        hidden
        data-testid="actual-cost-documents-input"
        onChange={(event) => void choose(event)}
      />
      <button type="button" className="btn btn--sm" onClick={() => input.current?.click()}>
        Importar faturas (PDF)
      </button>

      {rows && (
        <Modal
          title="Importar faturas e orçamentos"
          size="xl"
          onClose={() => !saving && close()}
          footer={
            <>
              <span className="small muted doc-import__sum">
                {chosen.length} documento{chosen.length === 1 ? "" : "s"} · {formatEur(totalApplied.toFixed(2))} sem IVA
              </span>
              <button type="button" className="btn" onClick={close} disabled={saving}>
                Cancelar
              </button>
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => void confirm()}
                disabled={saving || progress !== null || chosen.length === 0 || problems.length > 0}
              >
                {saving ? "A registar…" : `Registar ${chosen.length} documento${chosen.length === 1 ? "" : "s"}`}
              </button>
            </>
          }
        >
          <p className="small muted">
            Confirme os valores lidos de cada PDF. Conta para a obra o valor <strong>sem IVA × %</strong> (use a % quando o
            documento é partilhado com outra obra). PDFs digitalizados não têm texto: preencha à mão ou deixe de fora.
          </p>
          {progress && <p className="small" role="status">{progress}</p>}
          {error && <Alert tone="danger" title="Atenção">{error}</Alert>}
          <ol className="doc-import">
            {rows.map((row, index) => {
              const status = STATUS[row.preview.status] ?? STATUS.erro;
              const locked = row.preview.duplicate || row.preview.status === "erro";
              const problem = row.include ? rowProblem(row) : null;
              const applied = appliedOf(row);
              const id = `doc-${index}`;
              return (
                <li key={row.preview.reference + index} className={`doc-import__item${row.include ? "" : " is-off"}`} aria-label={row.preview.file_name}>
                  <div className="doc-import__head">
                    <label className="doc-import__include">
                      <input
                        type="checkbox"
                        checked={row.include}
                        disabled={locked}
                        onChange={(e) => update(index, { include: e.target.checked })}
                      />
                      <span className="doc-import__file">{row.preview.file_name}</span>
                    </label>
                    {row.preview.duplicate ? <Badge tone="neutral">Já registado</Badge> : <Badge tone={status.tone}>{status.label}</Badge>}
                  </div>
                  {(row.preview.total_label || row.preview.messages.length > 0) && (
                    <p className="small muted doc-import__hint">
                      {[
                        row.preview.total_label && `Valor lido de: ${row.preview.total_label}`,
                        row.preview.vat_excluded && "o documento indica que o IVA acresce",
                        ...row.preview.messages,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  )}
                  {!locked && (
                    <div className="doc-import__fields">
                      <div className="field doc-import__wide">
                        <label htmlFor={`${id}-category`}>Categoria *</label>
                        <select id={`${id}-category`} className="select" value={row.category} onChange={(e) => update(index, { category: e.target.value })}>
                          <option value="">— escolher —</option>
                          {categories.map((c) => (
                            <option key={c.code} value={c.code}>{c.label} ({c.code})</option>
                          ))}
                        </select>
                        {row.preview.suggested_category && row.category === row.preview.suggested_category && (
                          <span className="small muted">Sugerida: a usada antes para este fornecedor.</span>
                        )}
                      </div>
                      <div className="field">
                        <label htmlFor={`${id}-net`}>Sem IVA (€) *</label>
                        <input id={`${id}-net`} className="input" inputMode="decimal" value={row.net} onChange={(e) => update(index, { net: e.target.value })} />
                      </div>
                      <div className="field">
                        <label htmlFor={`${id}-vat`}>IVA (€)</label>
                        <input id={`${id}-vat`} className="input" inputMode="decimal" value={row.vat} onChange={(e) => update(index, { vat: e.target.value })} />
                      </div>
                      <div className="field">
                        <label htmlFor={`${id}-total`}>Total do documento (€)</label>
                        <input id={`${id}-total`} className="input" inputMode="decimal" value={row.total} onChange={(e) => update(index, { total: e.target.value })} />
                      </div>
                      <div className="field">
                        <label htmlFor={`${id}-share`}>% desta obra</label>
                        <input id={`${id}-share`} className="input" inputMode="decimal" value={row.share} onChange={(e) => update(index, { share: e.target.value })} />
                      </div>
                      <div className="field">
                        <label htmlFor={`${id}-date`}>Data</label>
                        <input id={`${id}-date`} className="input" type="date" value={row.date} onChange={(e) => update(index, { date: e.target.value })} />
                      </div>
                      <div className="field">
                        <label htmlFor={`${id}-number`}>Nº documento</label>
                        <input id={`${id}-number`} className="input" maxLength={100} value={row.number} onChange={(e) => update(index, { number: e.target.value })} />
                      </div>
                      <div className="field doc-import__wide">
                        <label htmlFor={`${id}-supplier`}>Fornecedor</label>
                        <input id={`${id}-supplier`} className="input" maxLength={200} value={row.supplier} onChange={(e) => update(index, { supplier: e.target.value })} />
                      </div>
                      <div className="field">
                        <label htmlFor={`${id}-nif`}>NIF</label>
                        <input id={`${id}-nif`} className="input" maxLength={32} value={row.nif} onChange={(e) => update(index, { nif: e.target.value })} />
                      </div>
                      <div className="field doc-import__wide">
                        <label htmlFor={`${id}-description`}>Descrição</label>
                        <input id={`${id}-description`} className="input" maxLength={2000} value={row.description} onChange={(e) => update(index, { description: e.target.value })} />
                      </div>
                    </div>
                  )}
                  {row.include && (
                    <p className={`small doc-import__applied${problem ? " text-danger" : ""}`}>
                      {problem ?? `Conta para a obra: ${formatEur(applied)}`}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
        </Modal>
      )}
    </>
  );
}
