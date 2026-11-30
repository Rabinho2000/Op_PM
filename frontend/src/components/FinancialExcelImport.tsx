import { ChangeEvent, useRef, useState } from "react";
import {
  FinancialExcelPreview,
  ProjectCosts,
  importFinancialExcel,
  previewFinancialExcel,
} from "../api/client";
import { Alert, Modal } from "./ui";
import { errorDetail } from "../utils/errors";
import { formatEur } from "../utils/money";

const sameMoney = (a: string | null, b: string | null) =>
  a === null || b === null ? a === b : Number(a).toFixed(2) === Number(b).toFixed(2);

/** Botão "Importar Excel do Financial": lê o ficheiro, mostra o que muda e só grava ao confirmar. */
export default function FinancialExcelImport({
  projectId,
  projectName,
  onImported,
}: {
  projectId: string;
  projectName: string;
  onImported: (costs: ProjectCosts) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<FinancialExcelPreview | null>(null);
  const [busy, setBusy] = useState<"reading" | "saving" | null>(null);
  const [error, setError] = useState<string | null>(null);

  function close() {
    setFile(null);
    setPreview(null);
    setError(null);
    if (input.current) input.current.value = "";
  }

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const chosen = event.target.files?.[0];
    if (!chosen) return;
    setFile(chosen);
    setPreview(null);
    setError(null);
    setBusy("reading");
    try {
      setPreview(await previewFinancialExcel(projectId, chosen));
    } catch (reason) {
      setError(errorDetail(reason, "Não foi possível ler o Excel."));
    } finally {
      setBusy(null);
    }
  }

  async function confirm() {
    if (!file) return;
    setBusy("saving");
    setError(null);
    try {
      onImported(await importFinancialExcel(projectId, file));
      close();
    } catch (reason) {
      setError(errorDetail(reason, "Não foi possível importar o Excel."));
    } finally {
      setBusy(null);
    }
  }

  const changed = preview
    ? preview.categories.filter((c) => c.amount !== null && !sameMoney(c.amount, c.current)).length +
      (preview.sale_price !== null && !sameMoney(preview.sale_price, preview.current_sale_price) ? 1 : 0)
    : 0;

  return (
    <>
      <input
        ref={input}
        type="file"
        accept=".xlsm,.xlsx,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        hidden
        data-testid="financial-excel-input"
        onChange={(event) => void choose(event)}
      />
      <button type="button" className="btn btn--sm" onClick={() => input.current?.click()} disabled={busy !== null}>
        Importar Excel do Financial
      </button>
      {file && (
        <Modal
          title="Importar Excel do Financial"
          size="xl"
          onClose={() => busy === null && close()}
          footer={
            <>
              <button type="button" className="btn" onClick={close} disabled={busy !== null}>
                Cancelar
              </button>
              <button type="button" className="btn btn--primary" onClick={() => void confirm()} disabled={!preview || busy !== null}>
                {busy === "saving" ? "A importar…" : "Importar valores"}
              </button>
            </>
          }
        >
          <p className="small muted" style={{ marginTop: 0 }}>
            Ficheiro <strong>{file.name}</strong> para a obra <strong>{projectName}</strong>.
            {preview?.client_name && (
              <>
                {" "}Cliente no Excel: <strong>{preview.client_name}</strong>. Confirme que é a obra certa.
              </>
            )}
          </p>
          {busy === "reading" && <p className="muted small">A ler o Excel…</p>}
          {error && <Alert tone="danger" title="Excel não importado">{error}</Alert>}
          {preview && (
            <>
              {preview.warnings.map((warning) => (
                <Alert key={warning} tone="warning">{warning}</Alert>
              ))}
              <div className="table-wrap">
                <table className="table project-costs__table">
                  <thead>
                    <tr>
                      <th scope="col">Categoria</th>
                      <th scope="col" className="num">Atual</th>
                      <th scope="col" className="num">No Excel</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.categories.map((c) => (
                      <tr key={c.code} className={c.amount !== null && !sameMoney(c.amount, c.current) ? "is-changed" : undefined}>
                        <th scope="row">
                          <span className="project-costs__label">{c.label}</span>
                          <span className="project-costs__code">{c.code}</span>
                        </th>
                        <td className="num muted">{formatEur(c.current)}</td>
                        <td className="num">{c.amount === null ? "fica como está" : formatEur(c.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">Custo total esperado</th>
                      <td />
                      <td className="num">{formatEur(preview.expected_cost_total)}</td>
                    </tr>
                    <tr>
                      <th scope="row">Preço de venda</th>
                      <td className="num muted">{formatEur(preview.current_sale_price)}</td>
                      <td className="num">{preview.sale_price === null ? "fica como está" : formatEur(preview.sale_price)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="small muted">
                {changed === 0 ? "Os valores já estão iguais ao Excel." : `${changed} valor${changed > 1 ? "es mudam" : " muda"}.`} Cada
                alteração fica no histórico da obra.
              </p>
            </>
          )}
        </Modal>
      )}
    </>
  );
}
