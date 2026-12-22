import type { GoalChartData, GoalChartMetric, GoalChartType } from "../api/client";
import "./GoalChartView.css";

// Gráficos em SVG simples (o projeto não usa biblioteca de gráficos): barras,
// linha, dispersão e circular. Cores só de variáveis do tema.

const PALETTE = [
  "var(--brand)",
  "var(--info)",
  "var(--violet)",
  "var(--warning)",
  "var(--success)",
  "var(--danger)",
  "var(--accent)",
  "var(--text-muted)",
];

export function formatChartValue(value: number, metric: GoalChartMetric): string {
  const text = value.toLocaleString("pt-PT", { maximumFractionDigits: metric === "kwp" ? 1 : 0 });
  return metric === "kwp" ? `${text} kWp` : text;
}

function niceMax(value: number): number {
  if (value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const steps = [1, 2, 2.5, 5, 10];
  return (steps.find((step) => step * magnitude >= value) ?? 10) * magnitude;
}

function shortLabel(label: string, max = 14): string {
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

function PieChart({ data, metric, title }: { data: GoalChartData; metric: GoalChartMetric; title: string }) {
  const total = data.points.reduce((sum, p) => sum + p.value, 0);
  let angle = -Math.PI / 2;
  const cx = 110;
  const cy = 110;
  const r = 90;
  return (
    <div className="gc-pie">
      <svg viewBox="0 0 220 220" role="img" aria-label={title} className="gc-svg gc-svg--pie">
        {total > 0 &&
          data.points.map((point, index) => {
            const slice = (point.value / total) * Math.PI * 2;
            const start = angle;
            angle += slice;
            const large = slice > Math.PI ? 1 : 0;
            const x1 = cx + r * Math.cos(start);
            const y1 = cy + r * Math.sin(start);
            const x2 = cx + r * Math.cos(angle);
            const y2 = cy + r * Math.sin(angle);
            const path =
              data.points.length === 1
                ? `M ${cx - r} ${cy} a ${r} ${r} 0 1 0 ${2 * r} 0 a ${r} ${r} 0 1 0 ${-2 * r} 0`
                : `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`;
            return (
              <path key={point.key} d={path} fill={PALETTE[index % PALETTE.length]} stroke="var(--surface)" strokeWidth={2}>
                <title>{`${point.label}: ${formatChartValue(point.value, metric)} (${Math.round((point.value / total) * 100)}%)`}</title>
              </path>
            );
          })}
      </svg>
      <ul className="gc-legend">
        {data.points.map((point, index) => (
          <li key={point.key}>
            <span className="gc-legend__swatch" style={{ background: PALETTE[index % PALETTE.length] }} aria-hidden="true" />
            <span className="gc-legend__label">{point.label}</span>
            <span className="gc-legend__value">
              {formatChartValue(point.value, metric)}
              {total > 0 && <span className="muted"> · {Math.round((point.value / total) * 100)}%</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CartesianChart({
  data,
  metric,
  type,
  title,
}: {
  data: GoalChartData;
  metric: GoalChartMetric;
  type: Exclude<GoalChartType, "pie">;
  title: string;
}) {
  const width = 640;
  const height = 260;
  const left = 52;
  const right = 12;
  const top = 14;
  const bottom = 46;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const peak = Math.max(...data.points.map((p) => p.value), 0);
  // Contagens: máximo múltiplo de 4 para as marcas (¼ do eixo) serem inteiras.
  const max = metric === "projects" ? Math.max(4, Math.ceil(peak / 4) * 4) : niceMax(peak);
  const n = data.points.length;
  const slot = plotW / Math.max(n, 1);
  const x = (i: number) => left + slot * i + slot / 2;
  const y = (v: number) => top + plotH - (v / max) * plotH;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  const line = data.points.map((p, i) => `${i === 0 ? "M" : "L"} ${x(i)} ${y(p.value)}`).join(" ");

  return (
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={title} className="gc-svg">
      {ticks.map((tick) => (
        <g key={tick}>
          <line x1={left} x2={width - right} y1={y(tick)} y2={y(tick)} className="gc-grid" />
          <text x={left - 6} y={y(tick) + 4} className="gc-axis" textAnchor="end">
            {tick.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}
          </text>
        </g>
      ))}
      {type === "bar" &&
        data.points.map((p, i) => {
          const barW = Math.min(48, slot * 0.7);
          return (
            <rect key={p.key} x={x(i) - barW / 2} y={y(p.value)} width={barW} height={top + plotH - y(p.value)} rx={3} fill="var(--brand)">
              <title>{`${p.label}: ${formatChartValue(p.value, metric)}`}</title>
            </rect>
          );
        })}
      {type === "line" && n > 1 && <path d={line} fill="none" stroke="var(--brand)" strokeWidth={2.5} />}
      {(type === "line" || type === "scatter") &&
        data.points.map((p, i) => (
          <circle key={p.key} cx={x(i)} cy={y(p.value)} r={type === "scatter" ? 6 : 4} fill={type === "scatter" ? "var(--info)" : "var(--brand)"}>
            <title>{`${p.label}: ${formatChartValue(p.value, metric)}`}</title>
          </circle>
        ))}
      {data.points.map((p, i) => (
        <text key={p.key} x={x(i)} y={height - bottom + 18} className="gc-axis" textAnchor="middle">
          {shortLabel(p.label, Math.max(6, Math.floor(slot / 7)))}
        </text>
      ))}
      <line x1={left} x2={width - right} y1={top + plotH} y2={top + plotH} className="gc-baseline" />
    </svg>
  );
}

export default function GoalChartView({
  data,
  type,
  metric,
  title,
}: {
  data: GoalChartData;
  type: GoalChartType;
  metric: GoalChartMetric;
  title: string;
}) {
  if (data.points.length === 0) return <p className="small muted">Nenhum projeto corresponde aos filtros.</p>;
  return type === "pie" ? (
    <PieChart data={data} metric={metric} title={title} />
  ) : (
    <CartesianChart data={data} metric={metric} type={type} title={title} />
  );
}
