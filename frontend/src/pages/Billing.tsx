// Faturação: marcos de pagamento que já podem ser faturados e previsão dos
// restantes pelo calendário de obras (datas de início e fim da obra).
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { BillingForecast, BillingForecastItem, getBillingForecast, setProjectPaymentState } from "../api/client";
import { Badge, Card, EmptyState, ErrorState, LoadingState, PageHeader } from "../components/ui";
import { useToast } from "../components/Toast";
import { useSession } from "../session/SessionContext";
import { errorDetail } from "../utils/errors";
import { formatDatePt } from "../utils/dates";
import { formatEur } from "../utils/money";
import "./Costs.css";
import EntityTag, { MetaLine } from "../components/EntityTag";

const MONTH_NAMES = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

const SOURCE_LABELS: Record<string, string> = {
  inicio_obra: "início da obra",
  fim_obra: "fim da obra",
  entrega: "entrega + 30 dias",
  fim_obra_30d: "fim da obra + 30 dias",
  estimativa: "estimativa",
};

const READY_REASON: Record<string, string> = {
  adjudicacao: "Projeto criado",
  entrada_obra: "Obra em construção",
  fim_obra: "Entregue ao cliente",
  pos_entrega: "30 dias após a entrega",
  certificado_final: "Certificado final / provisório",
};

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function sumOf(items: BillingForecastItem[]): string | null {
  const known = items.filter((item) => item.amount !== null);
  return known.length ? known.reduce((acc, item) => acc + Number(item.amount), 0).toFixed(2) : null;
}

function monthLabel(key: string): string {
  const [year, month] = key.split("-");
  return `${MONTH_NAMES[Number(month) - 1]} ${year}`;
}

function ProjectCell({ item }: { item: BillingForecastItem }) {
  return (
    <th scope="row">
      <Link to={`/projects/${item.project_id}`}>{item.project_name}</Link>
      <span className="costs-table__sub"><MetaLine parts={[item.client_name, item.pm_name && <EntityTag kind="person" name={item.pm_name} />, item.lifecycle_label]} /></span>
    </th>
  );
}

export default function BillingPage() {
  const { can } = useSession();
  const { notify } = useToast();
  const [data, setData] = useState<BillingForecast | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [milestone, setMilestone] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const canInvoice = can("payment.edit");

  useEffect(() => {
    let cancelled = false;
    setError(null);
    getBillingForecast()
      .then((result) => !cancelled && setData(result))
      .catch((reason) => !cancelled && setError(errorDetail(reason, "Não foi possível carregar a faturação.")));
    return () => {
      cancelled = true;
    };
  }, [reload]);

  const items = useMemo(() => {
    if (!data) return [];
    const needle = query.trim().toLocaleLowerCase("pt-PT");
    return data.items.filter(
      (item) =>
        (!milestone || item.milestone === milestone) &&
        (!needle || [item.project_name, item.client_name, item.pm_name].some((v) => v?.toLocaleLowerCase("pt-PT").includes(needle))),
    );
  }, [data, milestone, query]);

  const today = todayIso();
  const ready = items.filter((item) => item.state === "faturavel");
  const late = items.filter((item) => item.state === "previsto" && item.date !== null && item.date < today);
  const upcoming = items.filter((item) => item.state === "previsto" && item.date !== null && item.date >= today);
  const undated = items.filter((item) => item.state === "sem_data");
  const months = useMemo(() => {
    const groups = new Map<string, BillingForecastItem[]>();
    for (const item of upcoming) {
      const key = (item.date as string).slice(0, 7);
      groups.set(key, [...(groups.get(key) ?? []), item]);
    }
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [upcoming]);
  const in90 = (() => {
    const limit = new Date();
    limit.setDate(limit.getDate() + 90);
    const iso = `${limit.getFullYear()}-${String(limit.getMonth() + 1).padStart(2, "0")}-${String(limit.getDate()).padStart(2, "0")}`;
    return upcoming.filter((item) => (item.date as string) <= iso);
  })();
  const hasAmounts = data?.has_amounts ?? false;

  async function markInvoiced(item: BillingForecastItem) {
    const key = `${item.project_id}:${item.milestone}`;
    if (!window.confirm(`Marcar a fatura de «${item.milestone_label}» de ${item.project_name} como emitida?`)) return;
    setBusy(key);
    try {
      await setProjectPaymentState(item.project_id, item.milestone, { invoiced: true });
      setData((current) =>
        current && { ...current, items: current.items.filter((i) => !(i.project_id === item.project_id && i.milestone === item.milestone)) },
      );
      notify(`Fatura de ${item.milestone_label} marcada como emitida.`, "success");
    } catch (reason) {
      notify(errorDetail(reason, "Não foi possível marcar a fatura."), "error");
    } finally {
      setBusy(null);
    }
  }

  function amountCell(item: BillingForecastItem) {
    return hasAmounts ? <td className="num">{formatEur(item.amount)}</td> : null;
  }

  function dateText(item: BillingForecastItem) {
    if (!item.date) return "—";
    const source = item.date_source ? SOURCE_LABELS[item.date_source] : null;
    return (
      <>
        {formatDatePt(item.date)}
        {source && <span className="costs-table__sub">{source}</span>}
      </>
    );
  }

  return (
    <div className="page costs-page">
      <PageHeader
        title="Faturação"
        subtitle="Marcos de pagamento por faturar: os que já podem ser faturados e a previsão dos restantes pelo calendário de obras."
      />

      <div className="costs-filters" role="group" aria-label="Filtros">
        <label>
          <span>Marco</span>
          <select value={milestone} onChange={(e) => setMilestone(e.target.value)}>
            <option value="">Todos</option>
            <option value="adjudicacao">Adjudicação</option>
            <option value="entrada_obra">Entrada de Obra</option>
            <option value="fim_obra">Fim de Obra</option>
            <option value="pos_entrega">30 dias após entrega</option>
            <option value="certificado_final">Certificado final</option>
          </select>
        </label>
        <label className="costs-filters__search">
          <span>Procurar</span>
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Obra, cliente ou PM" />
        </label>
      </div>

      {error ? (
        <ErrorState message={error} onRetry={() => setReload((n) => n + 1)} />
      ) : !data ? (
        <LoadingState label="A carregar faturação…" />
      ) : (
        <>
          <dl className="cost-summary costs-summary" aria-label="Resumo">
            <div>
              <dt>Pode faturar já</dt>
              <dd data-testid="billing-ready">
                {ready.length}
                {hasAmounts && sumOf(ready) && <span className="cost-summary__pct">{formatEur(sumOf(ready))}</span>}
              </dd>
            </div>
            <div>
              <dt>Previsto com data passada</dt>
              <dd className={late.length ? "text-danger" : undefined}>{late.length}</dd>
            </div>
            <div>
              <dt>Próximos 90 dias</dt>
              <dd>
                {in90.length}
                {hasAmounts && sumOf(in90) && <span className="cost-summary__pct">{formatEur(sumOf(in90))}</span>}
              </dd>
            </div>
            <div>
              <dt>Sem data prevista</dt>
              <dd>{undated.length}</dd>
            </div>
          </dl>

          <Card title={`Pode faturar já (${ready.length})`} icon="receipt" tone="success" flush>
            {ready.length === 0 ? (
              <EmptyState compact title="Nada por faturar" text="Não há marcos prontos a faturar com estes filtros." />
            ) : (
              <div className="table-wrap">
                <table className="table costs-table">
                  <thead>
                    <tr>
                      <th scope="col">Obra</th>
                      <th scope="col">Marco</th>
                      <th scope="col">Porquê</th>
                      {hasAmounts && <th scope="col" className="num">Valor</th>}
                      {canInvoice && <th scope="col"><span className="sr-only">Ações</span></th>}
                    </tr>
                  </thead>
                  <tbody>
                    {ready.map((item) => (
                      <tr key={`${item.project_id}:${item.milestone}`}>
                        <ProjectCell item={item} />
                        <td><Badge tone="success">{item.milestone_label}</Badge></td>
                        <td>
                          {READY_REASON[item.milestone]}
                          {item.date && <span className="costs-table__sub">desde {formatDatePt(item.date)}</span>}
                        </td>
                        {amountCell(item)}
                        {canInvoice && (
                          <td className="project-actual-costs__actions">
                            <button
                              type="button"
                              className="btn btn--sm"
                              disabled={busy === `${item.project_id}:${item.milestone}`}
                              onClick={() => void markInvoiced(item)}
                              aria-label={`Marcar fatura emitida: ${item.milestone_label} — ${item.project_name}`}
                            >
                              Fatura emitida
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {late.length > 0 && (
            <Card title={`Previsto com data passada (${late.length})`} icon="alert" tone="warning" flush>
              <p className="costs-note costs-note--inset">
                A data prevista no calendário de obras já passou mas o estado da obra ainda não permite faturar: confirme o estado da obra ou atualize as datas.
              </p>
              <ForecastTable items={late} amountCell={amountCell} dateText={dateText} hasAmounts={hasAmounts} />
            </Card>
          )}

          <Card title="Previsão por mês" icon="calendar" flush>
            {months.length === 0 ? (
              <EmptyState compact title="Sem previsão" text="Nenhum marco com data prevista no calendário de obras." />
            ) : (
              months.map(([key, group]) => (
                <section key={key} className="billing-month" aria-label={monthLabel(key)}>
                  <h3 className="billing-month__title">
                    <span>{monthLabel(key)}</span>
                    <span className="muted">
                      {group.length} marco{group.length === 1 ? "" : "s"}
                      {hasAmounts && sumOf(group) && ` · ${formatEur(sumOf(group))}`}
                    </span>
                  </h3>
                  <ForecastTable items={group} amountCell={amountCell} dateText={dateText} hasAmounts={hasAmounts} />
                </section>
              ))
            )}
          </Card>

          {undated.length > 0 && (
            <Card title={`Sem data prevista (${undated.length})`} flush>
              <p className="costs-note costs-note--inset">Obras sem datas de início/fim no calendário de obras.</p>
              <ForecastTable items={undated} amountCell={amountCell} dateText={dateText} hasAmounts={hasAmounts} />
            </Card>
          )}

          <p className="costs-note">
            Regras: Adjudicação quando o projeto é criado; Entrada de Obra quando passa a Construção; Fim de Obra quando é entregue ao cliente; 30 dias após entrega (só obras com essa parcela no contrato) 30 dias depois de entregue;
            Certificado final com o certificado final, ou com o certificado provisório da DGEG e a obra entregue. A previsão usa o início e o fim
            da obra no calendário; sem certificado provisório, o certificado final é estimado {data.certificate_lag_days} dias depois do fim da obra.
            {" Os valores vêm do preço de venda e da % de cada marco definida no contrato (separador Custos de cada obra)."}
          </p>
        </>
      )}
    </div>
  );
}

function ForecastTable({
  items,
  amountCell,
  dateText,
  hasAmounts,
}: {
  items: BillingForecastItem[];
  amountCell: (item: BillingForecastItem) => JSX.Element | null;
  dateText: (item: BillingForecastItem) => JSX.Element | string;
  hasAmounts: boolean;
}) {
  return (
    <div className="table-wrap">
      <table className="table costs-table">
        <thead>
          <tr>
            <th scope="col">Obra</th>
            <th scope="col">Marco</th>
            <th scope="col">Data prevista</th>
            {hasAmounts && <th scope="col" className="num">Valor</th>}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={`${item.project_id}:${item.milestone}`}>
              <ProjectCell item={item} />
              <td>{item.milestone_label}</td>
              <td>{dateText(item)}</td>
              {amountCell(item)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
