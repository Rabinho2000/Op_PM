import { MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { CumulativeBuilt, errorMessage, getCumulativeBuilt } from "../api/client";
import { todayIsoLisbon } from "../utils/dates";
import { Card, ErrorState, LoadingState } from "./ui";
import "./KwpCumulativeChart.css";

// kWp construído acumulado ao longo do ano (comissionamento concluído), em
// área por degraus, com a linha de ritmo da meta anual. Passar o cursor mostra
// o total nesse dia. Os valores vêm calculados do servidor.

const PAD = { top: 16, right: 24, bottom: 34, left: 56 };
const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const DAY_MS = 86_400_000;

const parse = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
};
const fmtKwp = (value: number) => value.toLocaleString("pt-PT", { maximumFractionDigits: 1 });
const fmtDay = (ms: number) =>
  new Intl.DateTimeFormat("pt-PT", { timeZone: "UTC", weekday: "long", day: "numeric", month: "short" }).format(new Date(ms));

function niceMax(value: number): number {
  if (value <= 0) return 10;
  const exponent = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((candidate) => candidate * exponent * 4 >= value) ?? 10;
  return step * exponent * 4;
}

export type CumulativeMetric = "kwp" | "installations";

export default function KwpCumulativeChart({
  year,
  metric = "kwp",
  showTarget = true,
  height: HEIGHT = 300,
  actions,
}: {
  year: number;
  /** Mostrar kWp (por omissão) ou número de instalações. */
  metric?: CumulativeMetric;
  showTarget?: boolean;
  height?: number;
  /** Botões extra no cabeçalho (modo de edição do painel). */
  actions?: React.ReactNode;
}) {
  const unit = metric === "kwp" ? "kWp" : "instalações";
  const fmtValue = (value: number) => (metric === "kwp" ? fmtKwp(value) : String(Math.round(value)));
  const [data, setData] = useState<CumulativeBuilt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState<number | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const load = () => {
    setError(null);
    setData(null);
    getCumulativeBuilt(year)
      .then(setData)
      .catch((reason) => setError(errorMessage(reason, "Não foi possível carregar o kWp construído.")));
  };
  useEffect(load, [year]);

  useEffect(() => {
    const element = wrapRef.current;
    if (!element) return undefined;
    const measure = () => setWidth(Math.max(320, element.clientWidth));
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [data]);

  const chart = useMemo(() => {
    if (!data) return null;
    const start = Date.UTC(year, 0, 1);
    const yearEnd = Date.UTC(year, 11, 31);
    const today = parse(todayIsoLisbon());
    const end = Math.min(yearEnd, Math.max(start, today));
    const points = data.points.map((point) => ({
      t: parse(point.date),
      cum: metric === "kwp" ? Number(point.cumulative_kwp) : point.cumulative_installations,
      count: point.cumulative_installations,
    }));
    const rawTarget = metric === "kwp" ? data.target_kwp : data.target_installations;
    const target = showTarget && rawTarget ? Number(rawTarget) : null;
    const total = points.length ? points[points.length - 1].cum : 0;
    const max = niceMax(Math.max(total, target ?? 0));
    const plotW = width - PAD.left - PAD.right;
    const plotH = HEIGHT - PAD.top - PAD.bottom;
    const x = (t: number) => PAD.left + ((t - start) / (yearEnd + DAY_MS - start)) * plotW;
    const y = (v: number) => PAD.top + plotH - (v / max) * plotH;
    // Degraus: o total mantém-se até ao dia seguinte com obras concluídas.
    let path = `M ${x(start)} ${y(0)}`;
    let last = 0;
    for (const point of points) {
      path += ` L ${x(point.t)} ${y(last)} L ${x(point.t)} ${y(point.cum)}`;
      last = point.cum;
    }
    path += ` L ${x(end + DAY_MS)} ${y(last)}`;
    const area = `${path} L ${x(end + DAY_MS)} ${y(0)} Z`;
    const ticks = [0, 1, 2, 3, 4].map((i) => (max / 4) * i);
    return { start, end, yearEnd, points, target, total, max, x, y, path, area, ticks, plotW, plotH };
  }, [data, width, year, metric, showTarget, HEIGHT]);

  const valueAt = (t: number) => {
    if (!chart) return { cum: 0, count: 0 };
    let cum = 0;
    let count = 0;
    for (const point of chart.points) {
      if (point.t > t) break;
      cum = point.cum;
      count = point.count;
    }
    return { cum, count };
  };

  function onMove(event: ReactMouseEvent<SVGSVGElement>) {
    if (!chart) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const px = ((event.clientX - rect.left) / rect.width) * width;
    const ratio = (px - PAD.left) / chart.plotW;
    if (ratio < 0 || ratio > 1) {
      setHover(null);
      return;
    }
    const t = chart.start + Math.floor((ratio * (chart.yearEnd + DAY_MS - chart.start)) / DAY_MS) * DAY_MS;
    setHover(Math.min(t, chart.end));
  }

  const hovered = hover !== null ? valueAt(hover) : null;

  return (
    <Card
      title={metric === "kwp" ? `kWp construído em ${year}` : `Instalações construídas em ${year}`}
      icon="activity"
      actions={
        <span className="kwp-chart__actions">
          {chart && (
            <span className="kwp-chart__total">
              <strong>
                {fmtValue(chart.total)} {unit}
              </strong>
              {chart.target !== null && (
                <span className="muted">
                  {" "}
                  de {fmtValue(chart.target)} {unit}
                </span>
              )}
            </span>
          )}
          {actions}
        </span>
      }
    >
      <p className="small muted kwp-chart__subtitle">
        {metric === "kwp" ? "Potência instalada acumulada" : "Instalações acumuladas"} (comissionamento concluído).
      </p>
      {error ? (
        <ErrorState message={error} onRetry={load} />
      ) : !chart ? (
        <LoadingState rows={3} />
      ) : (
        <div ref={wrapRef} className="kwp-chart">
          <svg
            width="100%"
            height={HEIGHT}
            viewBox={`0 0 ${width} ${HEIGHT}`}
            role="img"
            aria-label={`${metric === "kwp" ? "kWp construído" : "Instalações construídas"} acumulado em ${year}: ${fmtValue(chart.total)} ${unit}`}
            onMouseMove={onMove}
            onMouseLeave={() => setHover(null)}
          >
            {chart.ticks.map((tick) => (
              <g key={tick}>
                <line className="kwp-chart__grid" x1={PAD.left} x2={width - PAD.right} y1={chart.y(tick)} y2={chart.y(tick)} />
                <text className="kwp-chart__label" x={PAD.left - 8} y={chart.y(tick) + 4} textAnchor="end">
                  {tick >= 1000 ? `${fmtKwp(tick / 1000)}k` : fmtValue(tick)}
                </text>
              </g>
            ))}
            {MONTHS.map((label, month) => {
              const t = Date.UTC(year, month, 1);
              return (
                <g key={label}>
                  <line className="kwp-chart__grid kwp-chart__grid--month" x1={chart.x(t)} x2={chart.x(t)} y1={PAD.top} y2={HEIGHT - PAD.bottom} />
                  <text className="kwp-chart__label" x={chart.x(t) + 4} y={HEIGHT - PAD.bottom + 18}>
                    {label}
                  </text>
                </g>
              );
            })}
            {chart.target !== null && (
              <>
                <line
                  className="kwp-chart__target"
                  x1={chart.x(chart.start)}
                  y1={chart.y(0)}
                  x2={chart.x(chart.yearEnd + DAY_MS)}
                  y2={chart.y(chart.target)}
                />
                <text className="kwp-chart__label kwp-chart__label--target" x={width - PAD.right - 4} y={chart.y(chart.target) - 6} textAnchor="end">
                  Ritmo da meta ({fmtValue(chart.target)} {unit})
                </text>
              </>
            )}
            <path className="kwp-chart__area" d={chart.area} />
            <path className="kwp-chart__line" d={chart.path} />
            {hover !== null && hovered && (
              <>
                <line className="kwp-chart__cursor" x1={chart.x(hover)} x2={chart.x(hover)} y1={PAD.top} y2={HEIGHT - PAD.bottom} />
                <circle className="kwp-chart__dot" cx={chart.x(hover)} cy={chart.y(hovered.cum)} r={6} />
              </>
            )}
          </svg>
          {hover !== null && hovered && (
            <div
              className="kwp-chart__tooltip"
              role="tooltip"
              style={{ left: `${(chart.x(hover) / width) * 100}%`, top: chart.y(hovered.cum) }}
            >
              <span>{fmtDay(hover)}</span>
              <strong>
                {fmtValue(hovered.cum)} {unit}
              </strong>
              <span>
                {hovered.count} {hovered.count === 1 ? "instalação" : "instalações"}
              </span>
            </div>
          )}
          {chart.points.length === 0 && <p className="small muted kwp-chart__empty">Ainda nenhuma obra concluída em {year}.</p>}
        </div>
      )}
    </Card>
  );
}
