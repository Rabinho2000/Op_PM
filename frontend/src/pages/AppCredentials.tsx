// Página "Credenciais": acessos às aplicações que a empresa usa, introduzidos
// à mão. As passwords ficam cifradas no servidor; a lista só diz se existe
// password. Ver uma password é um pedido próprio, fica registado e o valor
// só vive em memória neste componente durante REVEAL_TTL_MS.
import { FormEvent, useEffect, useMemo, useState } from "react";
import {
  AppCredential,
  AppCredentialHistoryEntry,
  AppCredentialInput,
  createAppCredential,
  deleteAppCredential,
  errorMessage,
  getAppCredentialHistory,
  listAppCredentials,
  revealAppCredential,
  updateAppCredential,
} from "../api/client";
import Icon from "../components/Icon";
import { REVEAL_TTL_MS } from "../components/ProjectLicensingPanel";
import { useToast } from "../components/Toast";
import { Alert, EmptyState, ErrorState, LoadingState, Modal, PageHeader } from "../components/ui";
import { useSession } from "../session/SessionContext";
import { formatDateTimePt } from "../utils/dates";
import "./AppCredentials.css";

const HISTORY_LABELS: Record<AppCredentialHistoryEntry["action"], string> = {
  created: "Criou",
  updated: "Alterou",
  password_changed: "Mudou a palavra-passe",
  password_removed: "Removeu a palavra-passe",
  revealed: "Viu a palavra-passe",
  deleted: "Removeu",
};

function matches(credential: AppCredential, query: string): boolean {
  if (!query) return true;
  const q = query.toLocaleLowerCase("pt");
  return [credential.name, credential.url, credential.username, credential.email, credential.notes].some((v) =>
    (v ?? "").toLocaleLowerCase("pt").includes(q)
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const { notify } = useToast();
  return (
    <button
      type="button"
      className="btn btn--ghost btn--icon btn--sm"
      aria-label={label}
      title={label}
      onClick={async () => notify((await copyText(value)) ? "Copiado." : "Não foi possível copiar.", "info")}
    >
      <Icon name="copy" size={15} />
    </button>
  );
}

function PasswordRow({ credential, canReveal }: { credential: AppCredential; canReveal: boolean }) {
  const { notify } = useToast();
  const [revealed, setRevealed] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (revealed === null) return undefined;
    const timer = window.setTimeout(() => {
      setRevealed(null);
      setVisible(false);
    }, REVEAL_TTL_MS);
    return () => window.clearTimeout(timer);
  }, [revealed]);

  if (!credential.has_password) return <span className="muted">Sem palavra-passe</span>;

  async function reveal() {
    setBusy(true);
    try {
      const result = await revealAppCredential(credential.id);
      setRevealed(result.password);
      setVisible(false);
    } catch (err) {
      notify(errorMessage(err, "Não foi possível obter a palavra-passe."), "error");
    } finally {
      setBusy(false);
    }
  }

  if (revealed === null) {
    return (
      <span className="credential-secret">
        <span aria-hidden="true">••••••••</span>
        {canReveal && (
          <button type="button" className="btn btn--sm" onClick={reveal} disabled={busy}>
            <Icon name="eye" size={14} /> {busy ? "A obter…" : "Ver"}
          </button>
        )}
      </span>
    );
  }
  return (
    <span className="credential-secret" role="region" aria-label={`Palavra-passe de ${credential.name}`}>
      <code className="credential-secret__value">{visible ? revealed : "••••••••"}</code>
      <button type="button" className="btn btn--sm" onClick={async () => notify((await copyText(revealed)) ? "Palavra-passe copiada." : "Não foi possível copiar.", "info")}>
        <Icon name="copy" size={14} /> Copiar
      </button>
      <button type="button" className="btn btn--sm btn--ghost" onClick={() => setVisible((v) => !v)}>
        {visible ? "Ocultar" : "Mostrar"}
      </button>
      <button
        type="button"
        className="btn btn--sm btn--ghost"
        onClick={() => {
          setRevealed(null);
          setVisible(false);
        }}
      >
        Fechar
      </button>
    </span>
  );
}

type Draft = { name: string; url: string; username: string; email: string; notes: string; password: string; removePassword: boolean };

function toDraft(c: AppCredential | null): Draft {
  return {
    name: c?.name ?? "",
    url: c?.url ?? "",
    username: c?.username ?? "",
    email: c?.email ?? "",
    notes: c?.notes ?? "",
    password: "",
    removePassword: false,
  };
}

function CredentialForm({
  credential,
  onClose,
  onSaved,
}: {
  credential: AppCredential | null;
  onClose: () => void;
  onSaved: (c: AppCredential) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(credential));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!draft.name.trim()) {
      setError("Indique o nome da aplicação.");
      return;
    }
    const body: AppCredentialInput = {
      name: draft.name.trim(),
      url: draft.url.trim() || null,
      username: draft.username.trim() || null,
      email: draft.email.trim() || null,
      notes: draft.notes.trim() || null,
    };
    if (draft.removePassword) body.password = null;
    else if (draft.password) body.password = draft.password;
    setSaving(true);
    setError(null);
    try {
      onSaved(credential ? await updateAppCredential(credential.id, body) : await createAppCredential(body));
    } catch (err) {
      const message = errorMessage(err, "Não foi possível guardar.");
      setError(message === "Corpo inválido." ? "Verifique os campos: o endereço tem de ser um endereço web." : message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={credential ? `Editar ${credential.name}` : "Nova credencial"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" form="app-credential-form" className="btn btn--primary" disabled={saving}>
            {saving ? "A guardar…" : "Guardar"}
          </button>
        </>
      }
    >
      <form id="app-credential-form" className="form-grid" onSubmit={submit} noValidate autoComplete="off">
        {error && (
          <div className="span-2">
            <Alert tone="danger">{error}</Alert>
          </div>
        )}
        <div className="field span-2">
          <label htmlFor="ac-name">Aplicação *</label>
          <input id="ac-name" className="input" value={draft.name} maxLength={200} onChange={(e) => set("name", e.target.value)} placeholder="Ex.: Portal do fornecedor" />
        </div>
        <div className="field span-2">
          <label htmlFor="ac-url">Endereço</label>
          <input id="ac-url" className="input" inputMode="url" value={draft.url} maxLength={500} onChange={(e) => set("url", e.target.value)} placeholder="https://…" />
        </div>
        <div className="field">
          <label htmlFor="ac-username">Utilizador</label>
          <input id="ac-username" className="input" value={draft.username} maxLength={256} onChange={(e) => set("username", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="ac-email">Email da conta</label>
          <input id="ac-email" className="input" type="email" value={draft.email} maxLength={320} onChange={(e) => set("email", e.target.value)} />
        </div>
        <div className="field span-2">
          <label htmlFor="ac-password">Palavra-passe</label>
          <div className="credential-password-input">
            <input
              id="ac-password"
              className="input"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              value={draft.password}
              maxLength={512}
              disabled={draft.removePassword}
              onChange={(e) => set("password", e.target.value)}
              placeholder={credential?.has_password ? "Deixe vazio para manter a atual" : ""}
            />
            <button type="button" className="btn btn--ghost" onClick={() => setShowPassword((v) => !v)}>
              {showPassword ? "Ocultar" : "Mostrar"}
            </button>
          </div>
          {credential?.has_password && (
            <label className="credential-check">
              <input type="checkbox" checked={draft.removePassword} onChange={(e) => set("removePassword", e.target.checked)} /> Remover a palavra-passe guardada
            </label>
          )}
        </div>
        <div className="field span-2">
          <label htmlFor="ac-notes">Notas</label>
          <textarea id="ac-notes" className="textarea" rows={3} value={draft.notes} maxLength={2000} onChange={(e) => set("notes", e.target.value)} placeholder="Ex.: conta partilhada, 2FA no telemóvel da empresa" />
        </div>
      </form>
    </Modal>
  );
}

function HistoryModal({ credential, onClose }: { credential: AppCredential; onClose: () => void }) {
  const [rows, setRows] = useState<AppCredentialHistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    getAppCredentialHistory(credential.id)
      .then(setRows)
      .catch((err) => setError(errorMessage(err, "Não foi possível carregar o histórico.")));
  }, [credential.id]);
  return (
    <Modal title={`Histórico: ${credential.name}`} onClose={onClose}>
      {error ? (
        <Alert tone="danger">{error}</Alert>
      ) : rows === null ? (
        <LoadingState rows={3} />
      ) : rows.length === 0 ? (
        <p className="muted">Sem registos.</p>
      ) : (
        <ul className="credential-history">
          {rows.map((row, index) => (
            <li key={`${row.created_at}-${index}`}>
              <span className="credential-history__when">{formatDateTimePt(row.created_at)}</span>
              <span>
                <strong>{row.person_name ?? "Sistema"}</strong> · {HISTORY_LABELS[row.action] ?? row.action}
                {row.detail ? ` (${row.detail})` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

export default function AppCredentials() {
  const { can } = useSession();
  const { notify } = useToast();
  const canEdit = can("app_credentials.edit");
  const canReveal = can("app_credentials.reveal");
  const [items, setItems] = useState<AppCredential[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<AppCredential | "new" | null>(null);
  const [history, setHistory] = useState<AppCredential | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    listAppCredentials()
      .then((rows) => !cancelled && setItems(rows))
      .catch((err) => !cancelled && setError(errorMessage(err, "Não foi possível carregar as credenciais.")));
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const visible = useMemo(() => (items ?? []).filter((c) => matches(c, query.trim())), [items, query]);

  function saved(credential: AppCredential) {
    setItems((list) => {
      const rest = (list ?? []).filter((c) => c.id !== credential.id);
      return [...rest, credential].sort((a, b) => a.name.localeCompare(b.name, "pt", { sensitivity: "base" }));
    });
    notify(editing === "new" ? "Credencial criada." : "Credencial atualizada.", "success");
    setEditing(null);
  }

  async function remove(credential: AppCredential) {
    if (!window.confirm(`Remover a credencial de ${credential.name}? A palavra-passe é apagada.`)) return;
    try {
      await deleteAppCredential(credential.id);
      setItems((list) => (list ?? []).filter((c) => c.id !== credential.id));
      notify("Credencial removida.", "success");
    } catch (err) {
      notify(errorMessage(err, "Não foi possível remover."), "error");
    }
  }

  return (
    <div className="app-credentials">
      <PageHeader
        title="Credenciais"
        subtitle="Acessos às aplicações que a empresa usa. As palavras-passe ficam cifradas e fica registado quem as vê."
        actions={
          canEdit ? (
            <button type="button" className="btn btn--primary" onClick={() => setEditing("new")}>
              <Icon name="plus" size={16} /> Nova credencial
            </button>
          ) : undefined
        }
      />

      <div className="app-credentials__search">
        <Icon name="search" size={16} />
        <input
          className="input"
          type="search"
          aria-label="Pesquisar credenciais"
          placeholder="Pesquisar aplicação, utilizador ou endereço"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      {error ? (
        <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
      ) : items === null ? (
        <LoadingState rows={4} />
      ) : items.length === 0 ? (
        <EmptyState
          icon="key"
          title="Ainda não há credenciais"
          text={canEdit ? "Use \"Nova credencial\" para guardar o primeiro acesso." : "Peça ao Chefe de Operações para as adicionar."}
        />
      ) : visible.length === 0 ? (
        <p className="muted">Nenhuma credencial corresponde à pesquisa.</p>
      ) : (
        <ul className="app-credentials__grid">
          {visible.map((c) => (
            <li key={c.id} className="card credential-card">
              <div className="credential-card__head">
                <span className="credential-card__icon" aria-hidden="true">
                  <Icon name="key" size={16} />
                </span>
                <div className="credential-card__title">
                  <h2>{c.name}</h2>
                  {c.url && (
                    <a href={c.url} target="_blank" rel="noopener noreferrer" className="credential-card__url">
                      {hostOf(c.url)} <Icon name="externalLink" size={12} />
                    </a>
                  )}
                </div>
              </div>
              <dl className="credential-card__fields">
                <div>
                  <dt>Utilizador</dt>
                  <dd>
                    {c.username ? (
                      <>
                        <span className="credential-card__value">{c.username}</span>
                        <CopyButton value={c.username} label={`Copiar utilizador de ${c.name}`} />
                      </>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </dd>
                </div>
                {c.email && (
                  <div>
                    <dt>Email</dt>
                    <dd>
                      <span className="credential-card__value">{c.email}</span>
                      <CopyButton value={c.email} label={`Copiar email de ${c.name}`} />
                    </dd>
                  </div>
                )}
                <div>
                  <dt>Palavra-passe</dt>
                  <dd>
                    <PasswordRow credential={c} canReveal={canReveal} />
                  </dd>
                </div>
              </dl>
              {c.notes && <p className="credential-card__notes">{c.notes}</p>}
              <div className="credential-card__foot">
                <span className="muted">
                  {c.updated_at ? `Atualizado ${formatDateTimePt(c.updated_at)}` : ""}
                  {c.updated_by_name ? ` por ${c.updated_by_name}` : ""}
                </span>
                {canEdit && (
                  <span className="credential-card__actions">
                    <button type="button" className="btn btn--sm btn--ghost" aria-label={`Histórico de ${c.name}`} onClick={() => setHistory(c)}>
                      <Icon name="history" size={14} /> Histórico
                    </button>
                    <button type="button" className="btn btn--sm" aria-label={`Editar ${c.name}`} onClick={() => setEditing(c)}>
                      <Icon name="wrench" size={14} /> Editar
                    </button>
                    <button type="button" className="btn btn--sm btn--ghost btn--icon" aria-label={`Remover ${c.name}`} title="Remover" onClick={() => remove(c)}>
                      <Icon name="trash" size={15} />
                    </button>
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {editing && <CredentialForm credential={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={saved} />}
      {history && <HistoryModal credential={history} onClose={() => setHistory(null)} />}
    </div>
  );
}
