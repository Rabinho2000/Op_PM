import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../api/client";
import Icon from "../../components/Icon";
import { AssistantStatus, getAssistantStatus, sendAssistantChat } from "./api";
import { AssistantMarkdown } from "./markdown";
import { addAssistantEntry, clearAssistantEntries, currentAssistantEntries, useAssistantEntries } from "./store";
import "./AssistantPanel.css";

const GENERAL_SUGGESTIONS = [
  "Que obras estão em construção?",
  "Que tarefas tenho em atraso?",
  "O que está planeado para esta semana?",
];
const PROJECT_SUGGESTIONS = [
  "Faz-me um resumo desta obra.",
  "Prepara um email ao cliente desta obra a confirmar a data de instalação.",
];

function disabledText(status: AssistantStatus): string {
  return status.reason === "sem_chave"
    ? "O assistente está ligado, mas falta a chave da API da Anthropic neste servidor. Fale com o administrador."
    : "O assistente ainda não está ligado neste servidor. Quando o administrador configurar a chave da API da Anthropic, fica disponível aqui.";
}

export default function AssistantPanel({ projectId, onClose }: { projectId: string | null; onClose: () => void }) {
  const entries = useAssistantEntries();
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    getAssistantStatus()
      .then(setStatus)
      .catch((err) => setStatusError(errorMessage(err)));
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [entries.length, busy]);

  const enabled = status?.enabled === true;

  async function send(text: string) {
    const question = text.trim();
    if (!question || busy || !enabled) return;
    setDraft("");
    addAssistantEntry({ role: "user", content: question });
    setBusy(true);
    try {
      const history = currentAssistantEntries()
        .filter((e) => !e.error)
        .map((e) => ({ role: e.role, content: e.content }));
      const res = await sendAssistantChat(history, projectId);
      addAssistantEntry({ role: "assistant", content: res.reply, tools: res.tools.map((t) => t.label) });
    } catch (err) {
      addAssistantEntry({ role: "assistant", content: errorMessage(err), error: true });
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void send(draft);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send(draft);
    }
  }

  async function copy(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      setTimeout(() => setCopied((c) => (c === id ? null : c)), 2000);
    } catch {
      setCopied(null);
    }
  }

  const suggestions = projectId ? [...PROJECT_SUGGESTIONS, ...GENERAL_SUGGESTIONS.slice(0, 1)] : GENERAL_SUGGESTIONS;

  return (
    <aside className="assistant-panel" role="dialog" aria-label="Assistente" aria-modal="false">
      <header className="assistant-panel__header">
        <span className="assistant-panel__title">
          <Icon name="sparkles" size={18} /> Assistente
        </span>
        <span className="assistant-panel__spacer" />
        {entries.length > 0 && (
          <button type="button" className="btn btn--ghost btn--sm" onClick={clearAssistantEntries} disabled={busy}>
            Nova conversa
          </button>
        )}
        <button type="button" className="btn btn--ghost btn--icon" onClick={onClose} aria-label="Fechar assistente">
          <Icon name="x" size={18} />
        </button>
      </header>

      <div className="assistant-panel__log" ref={logRef} aria-live="polite">
        {statusError && <p className="assistant-panel__notice assistant-panel__notice--error">{statusError}</p>}
        {status && !enabled && <p className="assistant-panel__notice">{disabledText(status)}</p>}
        {entries.length === 0 && enabled && (
          <div className="assistant-panel__intro">
            <p>
              Pergunte sobre as suas obras, tarefas, planeamento e pedidos de material, ou peça um rascunho de email. O assistente vê
              o mesmo que você vê na aplicação e não altera nada.
            </p>
            <div className="assistant-panel__suggestions">
              {suggestions.map((s) => (
                <button key={s} type="button" className="assistant-panel__chip" onClick={() => void send(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {entries.map((entry) => (
          <div
            key={entry.id}
            className={`assistant-msg assistant-msg--${entry.role}${entry.error ? " assistant-msg--error" : ""}`}
          >
            {entry.role === "assistant" && !entry.error ? <AssistantMarkdown text={entry.content} /> : <p>{entry.content}</p>}
            {entry.role === "assistant" && !entry.error && (
              <div className="assistant-msg__foot">
                {entry.tools && entry.tools.length > 0 && <span className="assistant-msg__tools">{entry.tools.join(" · ")}</span>}
                <button type="button" className="assistant-msg__copy" onClick={() => void copy(entry.id, entry.content)}>
                  {copied === entry.id ? "Copiado" : "Copiar"}
                </button>
              </div>
            )}
          </div>
        ))}
        {busy && (
          <div className="assistant-msg assistant-msg--assistant assistant-msg--busy" role="status">
            A consultar os dados…
          </div>
        )}
      </div>

      <form className="assistant-panel__form" onSubmit={onSubmit}>
        <label htmlFor="assistant-input" className="sr-only">
          Pergunta ao assistente
        </label>
        <textarea
          id="assistant-input"
          ref={inputRef}
          className="input assistant-panel__input"
          rows={2}
          maxLength={6000}
          placeholder={enabled ? "Escreva a sua pergunta… (Enter envia)" : "Assistente indisponível"}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          disabled={!enabled || busy}
        />
        <button type="submit" className="btn btn--primary" disabled={!enabled || busy || !draft.trim()}>
          Enviar
        </button>
      </form>
      <p className="assistant-panel__disclaimer">O assistente pode enganar-se. Confirme os dados importantes na aplicação.</p>
    </aside>
  );
}
