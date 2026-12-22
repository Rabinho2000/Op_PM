// Página Custos: custo esperado, custo real e margens de todas as obras
// visíveis, com análise por obra, por categoria do Financial, por mês e por ano.
// O período escolhido filtra só os custos reais (data do documento); o custo
// esperado e o preço de venda são sempre o total de cada obra.
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { CostsOverview, CostsOverviewProject, getCostsOverview } from "../api/client";
import { Card, EmptyState, ErrorState, LoadingState, PageHeader } from "../components/ui";
import { errorDetail } from "../utils/errors";
import { formatEur } from "../utils/money";
import "./Costs.css";
import EntityTag, { MetaLine } from "../components/EntityTag";

const MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const MONTH_NAMES = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

type SortKey = "name" | "sale_price" | "expected_cost" | "expected_margin_pct" | "actual_cost" | "spent_pct" | "current_margin";

const COLUMNS: { key: SortKey; label: string; numeric?: boolean }[] = [
  { key: "name", label: "Obra" },
  { key: "sale_price", label: "Preço de venda", numeric: true },
  { key: "expected_cost", label: "Custo esperado", numeric: true },
  { key: "expected_margin_pct", label: "Margem esperada", numeric: true },
  { key: "actual_cost", label: "Custo real", numeric: true },
  { key: "spent_pct", label: "% gasto", numeric: true },
  { key: "current_margin", label: "Margem atual", numeric: true },
];

function num(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function pct(value: string | null): string {
  const n = num(value);
  return n === null ? "—" : `${n.toLocaleString("pt-PT", { maximumFractionDigits: 1 })} %`;
}

function periodOf(year: string, month: string): { date_from?: string; date_to?: string } {
  if (!year) return {};
  if (!month) return { date_from: `${year}-01-01`, date_to: `${year}-12-31` };
  const m = Number(month);
  const last = new Date(Number(year), m, 0).getDate();
  const mm = String(m).padStart(2, "0");
  return { date_from: `${year}-${mm}-01`, date_to: `${year}-${mm}-${last}` };
}

function hasCosts(p: CostsOverviewProject): boolean {
  return p.sale_price !== null || p.expected_cost !== null || num(p.actual_cost_all_time) !== 0;
}

function csvCell(value: string | null): string {
  const text = value ?? "";
  return /[";\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function decimalPt(value: string | null): string {
  return value === null ? "" : value.replace(".", ",");
}

function exportCsv(rows: CostsOverviewProject[], periodLabel: string) {
  const header = [
    "Obra", "Cliente", "PM", "Estado", "Preço de venda", "Custo esperado", "Margem esperada",
    "Margem esperada %", `Custo real (${periodLabel})`, "Custo real (total)", "% gasto", "Margem atual",
  ];
  const lines = rows.map((r) =>
    [
      r.name, r.client_name, r.pm_name, r.lifecycle_label, decimalPt(r.sale_price), decimalPt(r.expected_cost),
      decimalPt(r.expected_margin), decimalPt(r.expected_margin_pct), decimalPt(r.actual_cost),
      decimalPt(r.actual_cost_all_time), decimalPt(r.spent_pct), decimalPt(r.current_margin),
    ].map(csvCell).join(";"),
  );
  // BOM para o Excel abrir os acentos corretamente.
  const blob = new Blob(["﻿" + [header.join(";"), ...lines].join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "custos-obras.csv";
  link.click();
  URL.revokeObjectURL(url);
}

function BarChart({ bars, title }: { bars: { label: string; full: string; value: number; documents: number }[]; title: string }) {
  const max = Math.max(...bars.map((b) => Math.abs(b.value)), 0);
  if (bars.length === 0 || max === 0) {
    return <p className="costs-chart__empty">Sem custos reais registados neste período.</p>;
  }
  return (
    <figure className="costs-chart" aria-label={title}>
      <div className="costs-chart__plot" role="list">
        {bars.map((bar) => {
          const height = Math.max(0, bar.value) / max * 100;
          const text = `${bar.full}: ${formatEur(String(bar.value))} · ${bar.documents} documento${bar.documents === 1 ? "" : "s"}`;
          return (
            <div className="costs-chart__col" role="listitem" key={bar.label} tabIndex={0} aria-label={text}>
              <span className="costs-chart__tip" aria-hidden="true">{text}</span>
              <span className="costs-chart__track">
                <span className="costs-chart__bar" style={{ height: `${height}%` }} />
              </span>
              <span className="costs-chart__label" aria-hidden="true">{bar.label}</span>
            </div>
          );
        })}
      </div>
    </figure>
  );
}

export default function CostsPage() {
  const [year, setYear] = useState("");
  const [month, setMonth] = useState("");
  const [query, setQuery] = useState("");
  const [onlyWithCosts, setOnlyWithCosts] = useState(true);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "name", desc: false });
  const [data, setData] = useState<CostsOverview | null>(null);
  const [years, setYears] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    getCostsOverview(periodOf(year, month))
      .then((result) => {
        if (cancelled) return;
        setData(result);
        // Os anos vêm sempre do histórico todo; junta o ano corrente.
        const all = new Set(result.years.map((y) => y.year));
        all.add(new Date().getFullYear());
        setYears([...all].sort((a, b) => b - a));
      })
      .catch((err) => !cancelled && setError(errorDetail(err, "Não foi possível carregar os custos.")));
    return () => {
      cancelled = true;
    };
  }, [year, month, reload]);

  const periodLabel = !year ? "todo o histórico" : month ? `${MONTH_NAMES[Number(month) - 1]} ${year}` : year;

  const rows = useMemo(() => {
    if (!data) return [];
    const needle = query.trim().toLocaleLowerCase("pt-PT");
    const filtered = data.projects.filter(
      (p) =>
        (!onlyWithCosts || hasCosts(p)) &&
        (!needle || [p.name, p.client_name, p.pm_name].some((v) => v?.toLocaleLowerCase("pt-PT").includes(needle))),
    );
    const factor = sort.desc ? -1 : 1;
    return [...filtered].sort((a, b) => {
      if (sort.key === "name") return a.name.localeCompare(b.name, "pt-PT") * factor;
      const av = num(a[sort.key]);
      const bv = num(b[sort.key]);
      if (av === null && bv === null) return a.name.localeCompare(b.name, "pt-PT");
      if (av === null) return 1; // vazios sempre no fim
      if (bv === null) return -1;
      return (av - bv) * factor;
    });
  }, [data, query, onlyWithCosts, sort]);

  const chart = useMemo(() => {
    if (!data) return [];
    if (year) {
      const byMonth = new Map(data.months.map((m) => [m.month, m]));
      return MONTHS.map((label, i) => {
        const key = `${year}-${String(i + 1).padStart(2, "0")}`;
        const m = byMonth.get(key);
        return { label, full: `${MONTH_NAMES[i]} ${year}`, value: num(m?.actual) ?? 0, documents: m?.documents ?? 0 };
      });
    }
    return data.years.map((y) => ({ label: String(y.year), full: String(y.year), value: num(y.actual) ?? 0, documents: y.documents }));
  }, [data, year]);

  const tableTotals = useMemo(() => {
    const sum = (pick: (r: CostsOverviewProject) => string | null) =>
      rows.reduce((acc, r) => acc + (num(pick(r)) ?? 0), 0).toFixed(2);
    return { sale: sum((r) => r.sale_price), expected: sum((r) => r.expected_cost), actual: sum((r) => r.actual_cost) };
  }, [rows]);

  function toggleSort(key: SortKey) {
    setSort((current) => (current.key === key ? { key, desc: !current.desc } : { key, desc: key !== "name" }));
  }

  const totals = data?.totals;
  const margin = num(totals?.expected_margin ?? null);

  return (
    <div className="page costs-page">
      <PageHeader
        title="Custos"
        subtitle="Custo esperado, custo real e margens das obras que pode ver. O período aplica-se aos custos reais (data da fatura)."
        actions={
          data && (
            <button type="button" className="btn btn--ghost" onClick={() => exportCsv(rows, periodLabel)} disabled={rows.length === 0}>
              Exportar CSV
            </button>
          )
        }
      />

      <div className="costs-filters" role="group" aria-label="Filtros">
        <label>
          <span>Ano</span>
          <select value={year} onChange={(e) => { setYear(e.target.value); setMonth(""); }}>
            <option value="">Todo o histórico</option>
            {years.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </label>
        <label>
          <span>Mês</span>
          <select value={month} onChange={(e) => setMonth(e.target.value)} disabled={!year}>
            <option value="">Ano inteiro</option>
            {MONTH_NAMES.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
          </select>
        </label>
        <label className="costs-filters__search">
          <span>Procurar</span>
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Obra, cliente ou PM" />
        </label>
        <label className="costs-filters__check">
          <input type="checkbox" checked={onlyWithCosts} onChange={(e) => setOnlyWithCosts(e.target.checked)} />
          <span>Só obras com valores</span>
        </label>
      </div>

      {error ? (
        <ErrorState message={error} onRetry={() => setReload((n) => n + 1)} />
      ) : !data || !totals ? (
        <LoadingState label="A carregar custos…" />
      ) : (
        <>
          <dl className="cost-summary costs-summary" aria-label="Resumo">
            <div>
              <dt>Preço de venda</dt>
              <dd>{formatEur(totals.sale_price)}</dd>
            </div>
            <div>
              <dt>Custo esperado</dt>
              <dd>{formatEur(totals.expected_cost)}</dd>
            </div>
            <div>
              <dt>Margem esperada</dt>
              <dd className={margin !== null && margin < 0 ? "text-danger" : undefined}>
                {formatEur(totals.expected_margin)}
                {totals.expected_margin_pct !== null && <span className="cost-summary__pct">{pct(totals.expected_margin_pct)}</span>}
              </dd>
            </div>
            <div>
              <dt>Custo real · {periodLabel}</dt>
              <dd data-testid="costs-actual-period">
                {formatEur(totals.actual_cost)}
                <span className="cost-summary__pct">
                  {totals.actual_documents} documento{totals.actual_documents === 1 ? "" : "s"}
                </span>
              </dd>
            </div>
          </dl>
          <p className="costs-note">
            {totals.projects_with_costs} de {totals.projects_count} obras com valores. A margem esperada conta só as obras com preço de venda e custo esperado.
          </p>

          <div className="costs-grid">
            <Card title={year ? `Custo real por mês · ${year}` : "Custo real por ano"} icon="barChart">
              <BarChart bars={chart} title={year ? `Custo real por mês em ${year}` : "Custo real por ano"} />
            </Card>

            <Card title={`Por categoria · ${periodLabel}`} flush>
              <div className="table-wrap">
                <table className="table costs-table">
                  <thead>
                    <tr>
                      <th scope="col">Categoria</th>
                      <th scope="col" className="num">Esperado</th>
                      <th scope="col" className="num">Real</th>
                      <th scope="col" className="num">Diferença</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.categories
                      .filter((c) => num(c.expected) !== 0 || num(c.actual) !== 0)
                      .map((c) => {
                        const diff = (num(c.actual) ?? 0) - (num(c.expected) ?? 0);
                        return (
                          <tr key={c.code}>
                            <th scope="row">{c.label}</th>
                            <td className="num">{formatEur(c.expected)}</td>
                            <td className="num">{formatEur(c.actual)}</td>
                            <td className={`num ${diff > 0 ? "text-danger" : ""}`}>{formatEur(diff.toFixed(2))}</td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
              {year && <p className="costs-note costs-note--inset">O esperado é o total das obras; o real é só o de {periodLabel}.</p>}
            </Card>
          </div>

          <Card title="Por obra" flush>
            {rows.length === 0 ? (
              <EmptyState title="Nenhuma obra" text="Nenhuma obra com valores corresponde aos filtros." compact />
            ) : (
              <div className="table-wrap">
                <table className="table costs-table costs-table--projects">
                  <thead>
                    <tr>
                      {COLUMNS.map((col) => (
                        <th
                          key={col.key}
                          scope="col"
                          className={col.numeric ? "num" : undefined}
                          aria-sort={sort.key === col.key ? (sort.desc ? "descending" : "ascending") : "none"}
                        >
                          <button type="button" className="costs-sort" onClick={() => toggleSort(col.key)}>
                            {col.key === "actual_cost" && year ? `Custo real (${periodLabel})` : col.label}
                            {sort.key === col.key && <span aria-hidden="true">{sort.desc ? " ↓" : " ↑"}</span>}
                          </button>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((p) => {
                      const currentMargin = num(p.current_margin);
                      const spent = num(p.spent_pct);
                      return (
                        <tr key={p.id}>
                          <th scope="row">
                            <Link to={`/projects/${p.id}?tab=custos`}>{p.name}</Link>
                            <span className="costs-table__sub">
                              <MetaLine parts={[p.client_name, p.pm_name && <EntityTag kind="person" name={p.pm_name} />, p.lifecycle_label]} />
                            </span>
                          </th>
                          <td className="num">{formatEur(p.sale_price)}</td>
                          <td className="num">{formatEur(p.expected_cost)}</td>
                          <td className="num">
                            {formatEur(p.expected_margin)}
                            {p.expected_margin_pct !== null && <span className="costs-table__sub">{pct(p.expected_margin_pct)}</span>}
                          </td>
                          <td className="num">{num(p.actual_cost_all_time) === 0 ? "—" : formatEur(p.actual_cost)}</td>
                          <td className={`num ${spent !== null && spent > 100 ? "text-danger" : ""}`}>{pct(p.spent_pct)}</td>
                          <td className={`num ${currentMargin !== null && currentMargin < 0 ? "text-danger" : ""}`}>
                            {formatEur(p.current_margin)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">Total ({rows.length} obra{rows.length === 1 ? "" : "s"})</th>
                      <td className="num">{formatEur(tableTotals.sale)}</td>
                      <td className="num">{formatEur(tableTotals.expected)}</td>
                      <td />
                      <td className="num">{formatEur(tableTotals.actual)}</td>
                      <td />
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </Card>
          <p className="costs-note">% gasto e margem atual usam todos os custos reais da obra (preço de venda − custo real até agora), seja qual for o período.</p>
        </>
      )}
    </div>
  );
}
