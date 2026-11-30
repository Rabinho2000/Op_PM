// "Dar entrada" e "Saída ou perda" no armazém central (fase 2 da revisão de
// usabilidade do inventário). Substitui "Registar movimento" (com Ajuste em
// números negativos e uma Transferência que o servidor nunca aceitou) e o
// "Stock inicial", que era a mesma operação que uma entrada.
//
// Entrada → POST /api/inventory/opening-stock?owner=… (entrada no armazém
// central da empresa, com chave de idempotência). Saída → ajuste negativo em
// POST /api/inventory/movements. A quantidade escrita é sempre positiva.
import { FormEvent, useMemo, useRef, useState } from "react";
import {
  createCentralMovement,
  createOpeningStock,
  errorMessage,
  InventoryItem,
  InventoryLocation,
  InventoryOwner,
} from "../api/client";
import { formatQuantity } from "../utils/quantities";
import { normalizeSearchText } from "../utils/text";
import { Alert, Modal } from "./ui";
import "./ProjectInventoryPanel.css";

export type StockOperation = "entrada" | "saida";

export const OWNER_LABELS: Record<InventoryOwner, string> = { solcor: "Solcor", verde_milenar: "Verde Milenar" };

const REASONS: Record<StockOperation, string[]> = {
  entrada: ["Material recebido", "Contagem inicial", "Correção de contagem", "Outro"],
  saida: ["Partido ou danificado", "Perdido ou roubado", "Correção de contagem", "Devolvido ao fornecedor", "Outro"],
};

function newKey(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `stock-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export default function InventoryStockModal({
  operation,
  items,
  owner,
  central,
  initialItem,
  onClose,
  onDone,
}: {
  operation: StockOperation;
  items: InventoryItem[];
  owner: InventoryOwner;
  central: InventoryLocation | null;
  initialItem?: InventoryItem | null;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const isEntry = operation === "entrada";
  const [query, setQuery] = useState("");
  const [item, setItem] = useState<InventoryItem | null>(initialItem ?? null);
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState(REASONS[operation][0]);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const key = useRef(newKey());

  const results = useMemo(() => {
    const q = normalizeSearchText(query.trim());
    const active = items.filter((i) => i.is_active);
    const matching = q
      ? active.filter((i) => normalizeSearchText([i.name, i.sku, i.manufacturer, i.model, i.category].filter(Boolean).join(" ")).includes(q))
      : active;
    return matching.slice(0, 8);
  }, [items, query]);

  const stock = item ? Number(item.physical_stock) : 0;
  const ownerLabel = OWNER_LABELS[owner];

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!item) {
      setError("Escolha o artigo.");
      return;
    }
    const value = Number(quantity);
    if (!(value > 0)) {
      setError("Indique uma quantidade maior que zero.");
      return;
    }
    if (!isEntry && value > stock) {
      setError(`Só há ${formatQuantity(stock, item.unit)} ${item.unit} em stock.`);
      return;
    }
    // A entrada sem localização vai para o armazém central da empresa (o servidor escolhe-o);
    // a saída precisa de saber de que armazém sai.
    if (!central && !isEntry) {
      setError(`Não há um armazém central ativo para ${ownerLabel}. Crie-o em Localizações.`);
      return;
    }
    const reference = [reason, note.trim()].filter(Boolean).join(" — ").slice(0, 256);
    setSaving(true);
    try {
      if (isEntry) {
        await createOpeningStock(
          {
            item_id: item.id,
            quantity: quantity.trim(),
            reference,
            idempotency_key: key.current,
            ...(central ? { location_id: central.id } : {}),
          },
          owner
        );
        onDone(`Entrada de ${formatQuantity(value, item.unit)} ${item.unit} de ${item.name} registada.`);
      } else {
        await createCentralMovement({
          item_id: item.id,
          movement_type: "ajuste",
          quantity: `-${quantity.trim()}`,
          location_id: central?.id,
          reference,
          idempotency_key: key.current,
        });
        onDone(`Saída de ${formatQuantity(value, item.unit)} ${item.unit} de ${item.name} registada.`);
      }
    } catch (err) {
      setError(errorMessage(err, "Não foi possível registar."));
      key.current = newKey();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={isEntry ? "Dar entrada no armazém" : "Registar saída ou perda"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" form="stock-form" className="btn btn--primary" disabled={saving}>
            {saving ? "A registar…" : isEntry ? "Dar entrada" : "Registar saída"}
          </button>
        </>
      }
    >
      <p className="stock-modal__where">
        {isEntry ? "Entra" : "Sai"} do armazém de <strong>{ownerLabel}</strong>
        {central ? <>: {central.name}</> : null}.
        {!isEntry && " Para material usado numa obra, use o separador Inventário do projeto."}
      </p>
      {error && <Alert tone="danger">{error}</Alert>}
      <form id="stock-form" className="form-grid" onSubmit={submit} noValidate>
        <div className="field span-2">
          <label htmlFor="stock-item">Artigo</label>
          {item ? (
            <div className="add-material__chosen">
              <span>
                <strong>{item.name}</strong>
                <span className="muted">
                  {" "}
                  · {item.sku} · em stock {formatQuantity(item.physical_stock, item.unit)} {item.unit}
                </span>
              </span>
              <button type="button" className="btn btn--sm btn--ghost" onClick={() => setItem(null)}>
                Trocar
              </button>
            </div>
          ) : (
            <>
              <input
                id="stock-item"
                className="input"
                type="search"
                autoComplete="off"
                placeholder="Pesquise pelo nome, referência ou categoria"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <ul className="add-material__results" aria-label="Artigos">
                {results.length === 0 && <li className="muted add-material__empty">Nenhum artigo encontrado.</li>}
                {results.map((candidate) => (
                  <li key={candidate.id}>
                    <button type="button" onClick={() => setItem(candidate)}>
                      <span className="add-material__name">{candidate.name}</span>
                      <span className="muted small">
                        {candidate.sku}
                        {candidate.category ? ` · ${candidate.category}` : ""} · em stock {formatQuantity(candidate.physical_stock, candidate.unit)} {candidate.unit}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
        <div className="field">
          <label htmlFor="stock-qty">Quantidade{item ? ` (${item.unit})` : ""}</label>
          <input
            id="stock-qty"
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
          <label htmlFor="stock-reason">Motivo</label>
          <select id="stock-reason" className="select" value={reason} onChange={(e) => setReason(e.target.value)}>
            {REASONS[operation].map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </div>
        <div className="field span-2">
          <label htmlFor="stock-note">Nota (opcional)</label>
          <input
            id="stock-note"
            className="input"
            value={note}
            maxLength={200}
            onChange={(e) => setNote(e.target.value)}
            placeholder={isEntry ? "Ex.: guia de remessa 1234" : "Ex.: caiu do camião"}
          />
        </div>
      </form>
    </Modal>
  );
}
