import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  errorMessage,
  listVacationBalances,
  setPersonBirthDate,
  updateVacationBalance,
  VacationBalance,
} from "../api/client";
import { useToast } from "./Toast";
import { Alert, Avatar, Badge, Card, EmptyState, ErrorState, LoadingState, Modal } from "./ui";

// Saldo anual de férias (23 dias úteis por ano, 1 deles o dia de aniversário; os
// dias de férias por gozar transitam). O servidor calcula tudo a partir das férias
// aprovadas; o Chefe de Operações só ajusta direito, transitados e aniversário.

function birthdayLabel(balance: VacationBalance): string {
  if (balance.birthday_month === null || balance.birthday_day === null) return "—";
  return `${String(balance.birthday_day).padStart(2, "0")}/${String(balance.birthday_month).padStart(2, "0")}`;
}

function EditBalanceModal({
  balance,
  onClose,
  onSaved,
}: {
  balance: VacationBalance;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { notify } = useToast();
  const [entitled, setEntitled] = useState(String(balance.entitled_days));
  const [carried, setCarried] = useState(balance.carried_over_is_manual ? String(balance.carried_over_days) : "");
  const [note, setNote] = useState(balance.note);
  const [birthDate, setBirthDate] = useState(
    balance.birthday_month && balance.birthday_day
      ? `2000-${String(balance.birthday_month).padStart(2, "0")}-${String(balance.birthday_day).padStart(2, "0")}`
      : "",
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const initialBirthDate = birthDate;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const entitledDays = Number(entitled);
    const carriedDays = carried.trim() === "" ? null : Number(carried);
    if (!Number.isInteger(entitledDays) || entitledDays < 0 || entitledDays > 60) {
      setError("Os dias de direito têm de ser um número inteiro entre 0 e 60.");
      return;
    }
    if (carriedDays !== null && (!Number.isInteger(carriedDays) || carriedDays < 0 || carriedDays > 60)) {
      setError("Os dias transitados têm de ser um número inteiro entre 0 e 60, ou ficar vazios.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await updateVacationBalance(balance.person_id, balance.year, {
        entitled_days: entitledDays,
        carried_over_days: carriedDays,
        note,
      });
      if (birthDate !== initialBirthDate) await setPersonBirthDate(balance.person_id, birthDate || null);
      notify("Saldo de férias atualizado.", "success");
      onSaved();
    } catch (reason) {
      setError(errorMessage(reason, "Não foi possível guardar o saldo."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={`Férias de ${balance.display_name} — ${balance.year}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" form="vacation-balance-form" className="btn btn--primary" disabled={saving}>
            {saving ? "A guardar…" : "Guardar"}
          </button>
        </>
      }
    >
      <form id="vacation-balance-form" className="form-grid" onSubmit={handleSubmit}>
        {error && (
          <div className="span-2">
            <Alert tone="danger">{error}</Alert>
          </div>
        )}
        <div className="field">
          <label htmlFor="vb-entitled">Dias de direito no ano</label>
          <input id="vb-entitled" className="input" type="number" min={0} max={60} value={entitled} onChange={(e) => setEntitled(e.target.value)} />
          <span className="small muted">Inclui o dia de aniversário (23 por omissão).</span>
        </div>
        <div className="field">
          <label htmlFor="vb-carried">Dias transitados do ano anterior</label>
          <input
            id="vb-carried"
            className="input"
            type="number"
            min={0}
            max={60}
            placeholder={`automático (${balance.carried_over_is_manual ? "—" : balance.carried_over_days})`}
            value={carried}
            onChange={(e) => setCarried(e.target.value)}
          />
          <span className="small muted">Vazio: calculado a partir do saldo de {balance.year - 1}.</span>
        </div>
        <div className="field span-2">
          <label htmlFor="vb-birthday">Data de aniversário</label>
          <input id="vb-birthday" className="input" type="date" value={birthDate} onChange={(e) => setBirthDate(e.target.value)} />
          <span className="small muted">Só o dia e o mês são usados e mostrados no calendário.</span>
        </div>
        <div className="field span-2">
          <label htmlFor="vb-note">Nota</label>
          <textarea id="vb-note" className="textarea" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </form>
    </Modal>
  );
}

export default function VacationBalances({
  year,
  canManage,
  reloadKey,
  onChanged,
}: {
  year: number;
  canManage: boolean;
  reloadKey: number;
  onChanged: () => void;
}) {
  const [balances, setBalances] = useState<VacationBalance[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<VacationBalance | null>(null);

  const load = useCallback(() => {
    setError(null);
    setBalances(null);
    listVacationBalances(year)
      .then(setBalances)
      .catch((reason) => setError(errorMessage(reason, "Não foi possível carregar os saldos de férias.")));
  }, [year]);

  useEffect(load, [load, reloadKey]);

  return (
    <Card title={`Saldo de férias ${year}`} icon="calendar" tone="violet" flush>
      {error && <ErrorState message={error} onRetry={load} />}
      {!error && balances === null && <LoadingState rows={3} />}
      {balances && balances.length === 0 && <EmptyState compact icon="calendar" title="Sem colaboradores." />}
      {balances && balances.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Saldo de férias por pessoa em {year}</caption>
            <thead>
              <tr>
                <th scope="col">Pessoa</th>
                <th scope="col">Aniversário</th>
                <th scope="col" title="Dias de direito no ano, incluindo o dia de aniversário">Direito</th>
                <th scope="col">Transitados</th>
                <th scope="col" title="Férias aprovadas (dias úteis)">Gozados</th>
                <th scope="col" title="Pedidos ainda por aprovar">Pendentes</th>
                <th scope="col">Saldo</th>
                {canManage && <th scope="col"><span className="sr-only">Ações</span></th>}
              </tr>
            </thead>
            <tbody>
              {balances.map((balance) => (
                <tr key={balance.person_id}>
                  <td>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                      <Avatar name={balance.display_name} personId={balance.person_id} small /> {balance.display_name}
                    </span>
                    {balance.note && <div className="small muted">{balance.note}</div>}
                  </td>
                  <td className="nowrap">
                    {birthdayLabel(balance)}
                    {balance.birthday_day_used && <span className="small muted"> · gozado</span>}
                  </td>
                  <td>{balance.entitled_days}</td>
                  <td>
                    {balance.carried_over_days}
                    {balance.carried_over_is_manual && <span className="small muted" title="Fixado pelo Chefe de Operações"> ✎</span>}
                  </td>
                  <td>{balance.used_days}</td>
                  <td>{balance.pending_days > 0 ? <Badge tone="warning">{balance.pending_days}</Badge> : <span className="muted">0</span>}</td>
                  <td>
                    <Badge tone={balance.remaining_days < 0 ? "danger" : balance.remaining_days <= 3 ? "warning" : "success"}>
                      {balance.remaining_days} {Math.abs(balance.remaining_days) === 1 ? "dia" : "dias"}
                    </Badge>
                  </td>
                  {canManage && (
                    <td>
                      <button
                        type="button"
                        className="btn btn--sm btn--ghost"
                        aria-label={`Ajustar férias de ${balance.display_name}`}
                        onClick={() => setEditing(balance)}
                      >
                        Ajustar
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <EditBalanceModal
          balance={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
            onChanged();
          }}
        />
      )}
    </Card>
  );
}
