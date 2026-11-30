import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  addWorkerTraining,
  createInstallerWorker,
  deleteInstallerWorker,
  deleteWorkerTraining,
  errorMessage,
  Installer,
  InstallerWorker,
  InstallerWorkerInput,
  listInstallerWorkers,
  updateInstallerWorker,
} from "../api/client";
import { formatDatePt, todayIsoLisbon } from "../utils/dates";
import { useToast } from "./Toast";
import { Alert, Badge, EmptyState, ErrorState, LoadingState, Modal } from "./ui";

// Trabalhadores de uma empresa instaladora: identificação, cargo/função e
// formações. Dados pessoais de pessoas externas — só com installer.manage.

const EMPTY: InstallerWorkerInput = {
  full_name: "",
  job_title: "",
  team_id: null,
  phone: null,
  email: null,
  citizen_card_number: null,
  citizen_card_expiry: null,
  nif: null,
  birth_date: null,
  social_security_number: null,
  notes: "",
  is_active: true,
};

function addMonthsIso(iso: string, months: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString().slice(0, 10);
}

/** «expirado» / «expira em breve» (60 dias) para documentos e formações. */
function expiryTone(iso: string | null, today: string): "danger" | "warning" | null {
  if (!iso) return null;
  if (iso < today) return "danger";
  if (iso <= addMonthsIso(today, 2)) return "warning";
  return null;
}

function WorkerModal({
  installer,
  worker,
  onClose,
  onSaved,
}: {
  installer: Installer;
  worker: InstallerWorker | null;
  onClose: () => void;
  onSaved: (worker: InstallerWorker | null) => void;
}) {
  const { notify } = useToast();
  const [form, setForm] = useState<InstallerWorkerInput>(() => (worker ? { ...worker } : { ...EMPTY }));
  const [current, setCurrent] = useState<InstallerWorker | null>(worker);
  const [training, setTraining] = useState({ name: "", provider: "", completed_on: "", expires_on: "" });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const today = todayIsoLisbon();

  const text = (key: keyof InstallerWorkerInput) => (form[key] as string | null) ?? "";
  const set = (key: keyof InstallerWorkerInput, value: string) =>
    setForm((prev) => ({ ...prev, [key]: value === "" && key !== "full_name" && key !== "job_title" && key !== "notes" ? null : value }));

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!form.full_name.trim()) {
      setError("Indique o nome.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = current
        ? await updateInstallerWorker(installer.id, current.id, form)
        : await createInstallerWorker(installer.id, form);
      notify(current ? "Trabalhador atualizado." : "Trabalhador adicionado. Já pode registar as formações.", "success");
      setCurrent(saved);
      onSaved(saved);
    } catch (reason) {
      setError(errorMessage(reason, "Não foi possível guardar o trabalhador."));
    } finally {
      setSaving(false);
    }
  }

  async function handleAddTraining() {
    if (!current || !training.name.trim()) return;
    setError(null);
    try {
      const updated = await addWorkerTraining(installer.id, current.id, {
        name: training.name.trim(),
        provider: training.provider.trim(),
        completed_on: training.completed_on || null,
        expires_on: training.expires_on || null,
        notes: "",
      });
      setCurrent(updated);
      setTraining({ name: "", provider: "", completed_on: "", expires_on: "" });
    } catch (reason) {
      setError(errorMessage(reason, "Não foi possível adicionar a formação."));
    }
  }

  async function handleRemoveTraining(trainingId: string) {
    if (!current) return;
    try {
      setCurrent(await deleteWorkerTraining(installer.id, current.id, trainingId));
    } catch (reason) {
      setError(errorMessage(reason, "Não foi possível remover a formação."));
    }
  }

  async function handleDelete() {
    if (!current || !window.confirm(`Apagar ${current.full_name} e todos os seus dados? Esta ação não se pode desfazer.`)) return;
    try {
      await deleteInstallerWorker(installer.id, current.id);
      notify("Trabalhador apagado.", "success");
      onSaved(null);
    } catch (reason) {
      setError(errorMessage(reason, "Não foi possível apagar o trabalhador."));
    }
  }

  return (
    <Modal
      title={current ? `${current.full_name} — ${installer.name}` : `Novo trabalhador — ${installer.name}`}
      onClose={onClose}
      footer={
        <>
          {current && (
            <button type="button" className="btn btn--danger" style={{ marginRight: "auto" }} onClick={() => void handleDelete()}>
              Apagar
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            Fechar
          </button>
          <button type="submit" form="worker-form" className="btn btn--primary" disabled={saving}>
            {saving ? "A guardar…" : current ? "Guardar dados" : "Adicionar"}
          </button>
        </>
      }
    >
      <form id="worker-form" className="form-grid" onSubmit={handleSubmit}>
        {error && (
          <div className="span-2">
            <Alert tone="danger">{error}</Alert>
          </div>
        )}
        <div className="field">
          <label htmlFor="w-name">Nome completo *</label>
          <input id="w-name" className="input" value={form.full_name} onChange={(e) => set("full_name", e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="w-job">Cargo / função</label>
          <input id="w-job" className="input" placeholder="Ex.: Eletricista" value={form.job_title} onChange={(e) => set("job_title", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="w-team">Equipa</label>
          <select id="w-team" className="select" value={form.team_id ?? ""} onChange={(e) => set("team_id", e.target.value)}>
            <option value="">— sem equipa —</option>
            {installer.teams.map((team) => (
              <option key={team.id} value={team.id}>
                {team.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="w-phone">Telefone</label>
          <input id="w-phone" className="input" type="tel" value={text("phone")} onChange={(e) => set("phone", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="w-email">Email</label>
          <input id="w-email" className="input" type="email" value={text("email")} onChange={(e) => set("email", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="w-birth">Data de nascimento</label>
          <input id="w-birth" className="input" type="date" value={text("birth_date")} onChange={(e) => set("birth_date", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="w-cc">N.º Cartão de Cidadão</label>
          <input id="w-cc" className="input" value={text("citizen_card_number")} onChange={(e) => set("citizen_card_number", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="w-cc-exp">Validade do Cartão de Cidadão</label>
          <input id="w-cc-exp" className="input" type="date" value={text("citizen_card_expiry")} onChange={(e) => set("citizen_card_expiry", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="w-nif">NIF</label>
          <input id="w-nif" className="input" inputMode="numeric" value={text("nif")} onChange={(e) => set("nif", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="w-niss">N.º Segurança Social</label>
          <input id="w-niss" className="input" inputMode="numeric" value={text("social_security_number")} onChange={(e) => set("social_security_number", e.target.value)} />
        </div>
        <div className="field span-2">
          <label htmlFor="w-notes">Notas</label>
          <textarea id="w-notes" className="textarea" rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} />
        </div>
        <label className="checkbox span-2">
          <input type="checkbox" checked={form.is_active} onChange={(e) => setForm((prev) => ({ ...prev, is_active: e.target.checked }))} />
          Ativo (desmarque quando deixar de trabalhar para o instalador)
        </label>
      </form>

      <h3 style={{ margin: "20px 0 8px", fontSize: "1rem" }}>Formações</h3>
      {!current ? (
        <p className="small muted">Adicione o trabalhador primeiro para registar as formações.</p>
      ) : (
        <>
          {current.trainings.length === 0 ? (
            <p className="small muted">Sem formações registadas.</p>
          ) : (
            <ul className="list">
              {current.trainings.map((item) => {
                const tone = expiryTone(item.expires_on, today);
                return (
                  <li key={item.id} className="list__item">
                    <div className="list__main">
                      <span className="list__title">{item.name}</span>
                      <div className="list__meta">
                        {[item.provider, item.completed_on && `feita a ${formatDatePt(item.completed_on)}`, item.expires_on && `válida até ${formatDatePt(item.expires_on)}`]
                          .filter(Boolean)
                          .join(" · ") || "—"}
                      </div>
                    </div>
                    {tone && <Badge tone={tone}>{tone === "danger" ? "Expirada" : "Expira em breve"}</Badge>}
                    <button type="button" className="btn btn--sm btn--ghost" aria-label={`Remover formação ${item.name}`} onClick={() => void handleRemoveTraining(item.id)}>
                      Remover
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="form-grid" style={{ marginTop: 10 }}>
            <div className="field">
              <label htmlFor="t-name">Formação</label>
              <input id="t-name" className="input" placeholder="Ex.: Trabalhos em altura" value={training.name} onChange={(e) => setTraining({ ...training, name: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="t-provider">Entidade formadora</label>
              <input id="t-provider" className="input" value={training.provider} onChange={(e) => setTraining({ ...training, provider: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="t-done">Data</label>
              <input id="t-done" className="input" type="date" value={training.completed_on} onChange={(e) => setTraining({ ...training, completed_on: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="t-exp">Válida até</label>
              <input id="t-exp" className="input" type="date" value={training.expires_on} onChange={(e) => setTraining({ ...training, expires_on: e.target.value })} />
            </div>
            <div className="span-2">
              <button type="button" className="btn btn--sm" disabled={!training.name.trim()} onClick={() => void handleAddTraining()}>
                Adicionar formação
              </button>
            </div>
          </div>
        </>
      )}
    </Modal>
  );
}

export default function InstallerWorkers({ installer }: { installer: Installer }) {
  const [workers, setWorkers] = useState<InstallerWorker[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<InstallerWorker | "new" | null>(null);
  const today = todayIsoLisbon();
  const teamName = (id: string | null) => installer.teams.find((team) => team.id === id)?.name ?? null;

  const load = useCallback(() => {
    setError(null);
    listInstallerWorkers(installer.id)
      .then(setWorkers)
      .catch((reason) => setError(errorMessage(reason, "Não foi possível carregar os trabalhadores.")));
  }, [installer.id]);

  useEffect(load, [load]);

  return (
    <section style={{ marginTop: 16 }} aria-label={`Trabalhadores de ${installer.name}`}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <h3 style={{ margin: 0, fontSize: "0.95rem" }}>Trabalhadores</h3>
        {workers && <span className="small muted">{workers.filter((w) => w.is_active).length} ativos</span>}
        <button type="button" className="btn btn--sm" style={{ marginLeft: "auto" }} onClick={() => setEditing("new")}>
          Adicionar trabalhador
        </button>
      </div>
      {error && <ErrorState message={error} onRetry={load} />}
      {!error && workers === null && <LoadingState rows={2} />}
      {workers && workers.length === 0 && <EmptyState compact title="Sem trabalhadores registados." />}
      {workers && workers.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Trabalhadores de {installer.name}</caption>
            <thead>
              <tr>
                <th scope="col">Nome</th>
                <th scope="col">Cargo / função</th>
                <th scope="col">Equipa</th>
                <th scope="col">Contacto</th>
                <th scope="col">Cartão de Cidadão</th>
                <th scope="col">Formações</th>
                <th scope="col"><span className="sr-only">Ações</span></th>
              </tr>
            </thead>
            <tbody>
              {workers.map((worker) => {
                const ccTone = expiryTone(worker.citizen_card_expiry, today);
                const expired = worker.trainings.filter((t) => expiryTone(t.expires_on, today) === "danger").length;
                return (
                  <tr key={worker.id} className={worker.is_active ? undefined : "muted"}>
                    <td>
                      {worker.full_name} {!worker.is_active && <Badge>Inativo</Badge>}
                    </td>
                    <td>{worker.job_title || <span className="muted">—</span>}</td>
                    <td>{teamName(worker.team_id) ?? <span className="muted">—</span>}</td>
                    <td className="nowrap">
                      {worker.phone ?? <span className="muted">—</span>}
                      {worker.email && <div className="small muted">{worker.email}</div>}
                    </td>
                    <td className="nowrap">
                      {worker.citizen_card_expiry ? `válido até ${formatDatePt(worker.citizen_card_expiry)}` : <span className="muted">—</span>}
                      {ccTone && (
                        <div>
                          <Badge tone={ccTone}>{ccTone === "danger" ? "Expirado" : "Expira em breve"}</Badge>
                        </div>
                      )}
                    </td>
                    <td>
                      {worker.trainings.length}
                      {expired > 0 && <Badge tone="danger">{expired} expirada{expired > 1 ? "s" : ""}</Badge>}
                    </td>
                    <td>
                      <button type="button" className="btn btn--sm btn--ghost" aria-label={`Abrir ficha de ${worker.full_name}`} onClick={() => setEditing(worker)}>
                        Ficha
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <WorkerModal
          installer={installer}
          worker={editing === "new" ? null : editing}
          onClose={() => {
            setEditing(null);
            load();
          }}
          onSaved={(saved) => {
            load();
            if (saved === null) setEditing(null);
          }}
        />
      )}
    </section>
  );
}
