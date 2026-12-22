// Relatório de atividade (semanal ou mensal): estado dos projetos, tarefas
// concluídas, atividade dos PMs na app e deslocações do planeamento.
// O Chefe de Operações e o Administrador veem todos os PMs; cada PM vê o seu.
import { useEffect, useState } from "react";
import { ActivityPersonReport, ActivityReport as Report, errorMessage, getActivityReport } from "../api/client";
import Icon from "../components/Icon";
import { Card, EmptyState, ErrorState, LoadingState, PageHeader } from "../components/ui";
import { addDaysIso, formatDatePt, todayIsoLisbon } from "../utils/dates";
import "./ActivityReport.css";
import EntityTag from "../components/EntityTag";

type PeriodKind = "week" | "month";

const ACTIVITY_LABELS: [keyof ActivityPersonReport["activity"]["counts"], string][] = [
  ["projetos", "Projetos"],
  ["dados_projeto", "Dados do projeto"],
  ["tarefas", "Tarefas"],
  ["planeamento", "Planeamento"],
  ["material", "Material"],
];

function shiftPeriod(kind: PeriodKind, iso: string, direction: 1 | -1): string {
  if (kind === "week") return addDaysIso(iso, 7 * direction);
  const [year, month] = iso.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1 + direction, 1));
  return target.toISOString().slice(0, 10);
}

const formatHours = (hours: number) => `${hours.toLocaleString("pt-PT", { maximumFractionDigits: 1 })} h`;
const formatKm = (km: number | null) => (km === null ? "—" : `${km.toLocaleString("pt-PT", { maximumFractionDigits: 0 })} km`);

function totalChanges(person: ActivityPersonReport): number {
  return Object.values(person.activity.counts).reduce((sum, value) => sum + (value ?? 0), 0);
}

function SummaryTable({ people }: { people: ActivityPersonReport[] }) {
  return (
    <Card title="Resumo por PM" icon="users" flush>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>PM</th>
              <th>Dias com atividade</th>
              <th>Alterações na app</th>
              <th>Tarefas concluídas</th>
              <th>Tarefas em atraso</th>
              <th>Deslocações</th>
              <th>Horas em deslocação</th>
              <th>Km (estimados)</th>
            </tr>
          </thead>
          <tbody>
            {people.map((p) => (
              <tr key={p.person_id}>
                <td>
                  <a href={`#pm-${p.person_id}`}><EntityTag kind="person" id={p.person_id} name={p.name} /></a>
                </td>
                <td>{p.activity.active_days}</td>
                <td>{totalChanges(p)}</td>
                <td>{p.tasks_done.length}</td>
                <td className={p.tasks_overdue ? "activity-report__warn" : undefined}>{p.tasks_overdue}</td>
                <td>{p.trips_total.count}</td>
                <td>{formatHours(p.trips_total.hours)}</td>
                <td>{formatKm(p.trips_total.km)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function PersonReport({ person, kmConfigured }: { person: ActivityPersonReport; kmConfigured: boolean }) {
  const projectCount = person.projects_by_status.reduce((sum, s) => sum + s.count, 0);
  return (
    <section className="activity-person" id={`pm-${person.person_id}`} aria-label={`Relatório de ${person.name}`}>
      <h2 className="activity-person__name"><EntityTag kind="person" id={person.person_id} name={person.name} /></h2>
      <div className="activity-person__stats">
        <div>
          <strong>{person.activity.active_days}</strong>
          <span>dias com atividade</span>
        </div>
        <div>
          <strong>{totalChanges(person)}</strong>
          <span>alterações na app</span>
        </div>
        <div>
          <strong>{person.tasks_done.length}</strong>
          <span>tarefas concluídas</span>
        </div>
        <div className={person.tasks_overdue ? "is-warn" : undefined}>
          <strong>{person.tasks_overdue}</strong>
          <span>tarefas em atraso</span>
        </div>
        <div>
          <strong>{person.trips_total.count}</strong>
          <span>deslocações</span>
        </div>
        <div>
          <strong>{formatKm(person.trips_total.km)}</strong>
          <span>{kmConfigured ? (person.trips_total.km_partial ? "estimados (parcial)" : "estimados") : "km por configurar"}</span>
        </div>
      </div>

      <div className="activity-person__grid">
        <Card title="Projetos" icon="folder">
          <p className="muted small">{projectCount} projetos atribuídos.</p>
          <ul className="activity-chips">
            {person.projects_by_status
              .filter((s) => s.count > 0)
              .map((s) => (
                <li key={s.status}>
                  {s.label} <strong>{s.count}</strong>
                </li>
              ))}
          </ul>
          <h3>Mudanças de estado</h3>
          {person.status_changes.length === 0 ? (
            <p className="muted small">Nenhuma neste período.</p>
          ) : (
            <ul className="activity-list">
              {person.status_changes.map((c, i) => (
                <li key={`${c.project_id}-${i}`}>
                  <span>
                    <strong>{c.project}</strong>: {c.from} → {c.to}
                  </span>
                  <span className="muted small">{formatDatePt(c.date)}</span>
                </li>
              ))}
            </ul>
          )}
          {(person.works_starting.length > 0 || person.works_finishing.length > 0) && (
            <>
              <h3>Obras</h3>
              <ul className="activity-list">
                {person.works_starting.map((w) => (
                  <li key={`s-${w.project_id}`}>
                    <span>
                      Começa: <strong>{w.project}</strong>
                    </span>
                    <span className="muted small">{formatDatePt(w.date)}</span>
                  </li>
                ))}
                {person.works_finishing.map((w) => (
                  <li key={`f-${w.project_id}`}>
                    <span>
                      Termina: <strong>{w.project}</strong>
                    </span>
                    <span className="muted small">{formatDatePt(w.date)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>

        <Card title="Tarefas concluídas" icon="checkCircle">
          {person.tasks_done.length === 0 ? (
            <p className="muted small">Nenhuma tarefa concluída neste período.</p>
          ) : (
            <ul className="activity-list">
              {person.tasks_done.map((t, i) => (
                <li key={`${t.title}-${i}`}>
                  <span>
                    {t.title} <span className="muted">· {t.project}</span>
                  </span>
                  <span className="muted small">{formatDatePt(t.date)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Atividade na app" icon="activity">
          <ul className="activity-bars">
            {ACTIVITY_LABELS.map(([key, label]) => {
              const value = person.activity.counts[key] ?? 0;
              const max = Math.max(1, ...ACTIVITY_LABELS.map(([k]) => person.activity.counts[k] ?? 0));
              return (
                <li key={key}>
                  <span>{label}</span>
                  <span className="activity-bars__track" aria-hidden="true">
                    <span style={{ width: `${(value / max) * 100}%` }} />
                  </span>
                  <strong>{value}</strong>
                </li>
              );
            })}
          </ul>
          <p className="muted small">Alterações registadas pela própria pessoa no período.</p>
        </Card>
      </div>

      <Card title="Deslocações (planeamento)" icon="mapPin" flush>
        {person.trips.length === 0 ? (
          <EmptyState compact icon="mapPin" title="Sem deslocações marcadas neste período." />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Hora</th>
                  <th>Tipo</th>
                  <th>Marcação</th>
                  <th>Projeto</th>
                  <th>Local</th>
                  <th>Horas</th>
                  <th>Km (ida e volta)</th>
                </tr>
              </thead>
              <tbody>
                {person.trips.map((t, i) => (
                  <tr key={`${t.date}-${t.start}-${i}`}>
                    <td className="nowrap">{formatDatePt(t.date)}</td>
                    <td className="nowrap">
                      {t.start}–{t.end}
                    </td>
                    <td>{t.category}</td>
                    <td>{t.title}</td>
                    <td>{t.project ?? <span className="muted">—</span>}</td>
                    <td>{t.place ?? <span className="muted">—</span>}</td>
                    <td className="nowrap">{formatHours(t.hours)}</td>
                    <td className="nowrap">{formatKm(t.km)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={6}>Total</th>
                  <th className="nowrap">{formatHours(person.trips_total.hours)}</th>
                  <th className="nowrap">{formatKm(person.trips_total.km)}</th>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Card>
    </section>
  );
}

export default function ActivityReport() {
  const [kind, setKind] = useState<PeriodKind>("week");
  const [reference, setReference] = useState(() => todayIsoLisbon());
  const [personId, setPersonId] = useState<string>("");
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setReport(null);
    getActivityReport({ period: kind, date: reference, personId: personId || null })
      .then((data) => !cancelled && setReport(data))
      .catch((err) => !cancelled && setError(errorMessage(err, "Não foi possível gerar o relatório.")));
    return () => {
      cancelled = true;
    };
  }, [kind, reference, personId, reloadKey]);

  return (
    <div className="activity-report">
      <PageHeader
        title="Relatório de atividade"
        subtitle={report ? `${report.period.label[0].toUpperCase()}${report.period.label.slice(1)}` : "Projetos, tarefas, atividade na app e deslocações."}
        actions={
          <button type="button" className="btn no-print" onClick={() => window.print()} disabled={!report}>
            <Icon name="fileText" size={16} /> Imprimir ou guardar PDF
          </button>
        }
      />

      <div className="activity-report__controls no-print" role="group" aria-label="Período do relatório">
        <div className="segmented" role="group" aria-label="Tipo de período">
          <button type="button" aria-pressed={kind === "week"} onClick={() => setKind("week")}>
            Semana
          </button>
          <button type="button" aria-pressed={kind === "month"} onClick={() => setKind("month")}>
            Mês
          </button>
        </div>
        <div className="cluster">
          <button type="button" className="btn btn--icon" aria-label="Período anterior" onClick={() => setReference((r) => shiftPeriod(kind, r, -1))}>
            <Icon name="chevronLeft" />
          </button>
          <button type="button" className="btn" onClick={() => setReference(todayIsoLisbon())}>
            {kind === "week" ? "Esta semana" : "Este mês"}
          </button>
          <button type="button" className="btn btn--icon" aria-label="Período seguinte" onClick={() => setReference((r) => shiftPeriod(kind, r, 1))}>
            <Icon name="chevronRight" />
          </button>
        </div>
        {report?.can_view_all && (
          <div className="field activity-report__pm">
            <label htmlFor="activity-pm">PM</label>
            <select id="activity-pm" className="select" value={personId} onChange={(e) => setPersonId(e.target.value)}>
              <option value="">Todos os PMs</option>
              {report.available_people.map((p) => (
                <option key={p.person_id} value={p.person_id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {error ? (
        <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
      ) : report === null ? (
        <LoadingState rows={6} />
      ) : report.people.length === 0 ? (
        <EmptyState icon="users" title="Sem PMs para mostrar neste relatório." />
      ) : (
        <>
          {!report.km_configured && (
            <p className="muted small activity-report__note">
              Os quilómetros aparecem quando o administrador configurar o ponto de partida das deslocações.
            </p>
          )}
          {report.people.length > 1 && <SummaryTable people={report.people} />}
          {report.people.map((p) => (
            <PersonReport key={p.person_id} person={p} kmConfigured={report.km_configured} />
          ))}
        </>
      )}
    </div>
  );
}
