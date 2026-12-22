import { PointerEvent as ReactPointerEvent, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  deleteGoalChart,
  DashboardWidget,
  DashboardWidgetKind,
  errorMessage,
  getPerformanceDashboard,
  GoalChart,
  Installer,
  listGoalCharts,
  listInstallers,
  Person,
  resetPerformanceDashboard,
  savePerformanceDashboard,
} from "../api/client";
import { ChartBuilderModal, ChartCard } from "./GoalCharts";
import Icon from "./Icon";
import { useToast } from "./Toast";
import { Alert, LoadingState } from "./ui";
import "./PerformanceDashboard.css";

// Painel de Metas editável. A disposição (ordem, largura, altura, opções de
// cada bloco) é igual para todos e só o Chefe de Operações e o Administrador a
// editam («Editar painel»). Os gráficos de metas continuam a ser criados e
// configurados (tipo, métrica, agrupamento, filtros) no editor de gráficos.

export const WIDGET_LABELS: Record<DashboardWidgetKind, string> = {
  kwp_cumulative: "Construído ao longo do ano",
  goals_list: "Metas do período",
  goals_progress: "Progresso das metas",
  goals_comparison: "Realizado, objetivo e ritmo",
  portfolio: "Portefólio por estado",
  yearly: "Instalações e kWp por ano",
  weekly_tasks: "Tarefas concluídas por semana",
  goal_chart: "Gráfico",
};

const FIXED_KINDS: DashboardWidgetKind[] = [
  "kwp_cumulative",
  "goals_list",
  "goals_progress",
  "goals_comparison",
  "portfolio",
  "yearly",
  "weekly_tasks",
];

const WIDTH_LABELS: Record<DashboardWidget["width"], string> = { 1: "¼", 2: "½", 3: "¾", 4: "Inteira" };
const HEIGHT_LABELS: Record<DashboardWidget["height"], string> = { s: "Pequena", m: "Média", l: "Grande" };
export const HEIGHT_PX: Record<DashboardWidget["height"], number> = { s: 260, m: 380, l: 560 };

export function defaultWidgets(charts: GoalChart[]): DashboardWidget[] {
  return [
    { id: "kwp_cumulative", kind: "kwp_cumulative", width: 4, height: "m", settings: { metric: "kwp", show_target: true } },
    { id: "goals_list", kind: "goals_list", width: 4, height: "m" },
    { id: "goals_progress", kind: "goals_progress", width: 2, height: "m" },
    { id: "goals_comparison", kind: "goals_comparison", width: 2, height: "m" },
    { id: "portfolio", kind: "portfolio", width: 2, height: "s" },
    { id: "yearly", kind: "yearly", width: 2, height: "s" },
    ...charts.map((chart) => ({ id: `chart-${chart.id}`, kind: "goal_chart" as const, chart_id: chart.id, width: 2 as const, height: "m" as const })),
    { id: "weekly_tasks", kind: "weekly_tasks", width: 4, height: "l" },
  ];
}

const MIN_HEIGHT = 160;
const MAX_HEIGHT = 1600;
const GRID_GAP = 18;

export function widgetHeight(widget: DashboardWidget): number {
  return widget.height_px ?? HEIGHT_PX[widget.height];
}

export interface WidgetRenderContext {
  widget: DashboardWidget;
  height: number;
  editing: boolean;
}

function moveItem<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export default function PerformanceDashboard({
  canManage,
  people,
  notice,
  renderWidget,
}: {
  canManage: boolean;
  people: Person[];
  notice?: ReactNode;
  /** Desenha os blocos fixos da página (o painel trata dos gráficos de metas). */
  renderWidget: (context: WidgetRenderContext) => ReactNode;
}) {
  const { notify } = useToast();
  const [charts, setCharts] = useState<GoalChart[] | null>(null);
  const [saved, setSaved] = useState<DashboardWidget[] | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<DashboardWidget[] | null>(null);
  const [saving, setSaving] = useState(false);
  // Bloco a ser arrastado: segue o cursor; o seu lugar na grelha fica marcado.
  const [drag, setDrag] = useState<{ id: string; offsetX: number; offsetY: number; x: number; y: number; width: number; height: number } | null>(null);
  const [editingChart, setEditingChart] = useState<GoalChart | "new" | null>(null);
  const [installers, setInstallers] = useState<Installer[]>([]);
  const editing = draft !== null;
  const gridRef = useRef<HTMLDivElement>(null);
  const [resizing, setResizing] = useState<string | null>(null);

  // Esticar/encolher: a largura encaixa nas 4 colunas da grelha; a altura é livre.
  function startResize(event: ReactPointerEvent<HTMLElement>, widget: DashboardWidget, mode: "both" | "width" | "height") {
    event.preventDefault();
    event.stopPropagation();
    const grid = gridRef.current;
    if (!grid) return;
    const tracks = getComputedStyle(grid).gridTemplateColumns.trim();
    const columns = tracks && tracks !== "none" ? tracks.split(/\s+/).length : 4;
    const columnWidth = (grid.clientWidth - GRID_GAP * (columns - 1)) / columns;
    const start = { x: event.clientX, y: event.clientY, width: Math.min(widget.width, columns), height: widgetHeight(widget) };
    setResizing(widget.id);
    const onMove = (move: PointerEvent) => {
      const patch: Partial<DashboardWidget> = {};
      if (mode !== "height") {
        const span = Math.round(start.width + (move.clientX - start.x) / (columnWidth + GRID_GAP));
        patch.width = Math.max(1, Math.min(4, span)) as DashboardWidget["width"];
      }
      if (mode !== "width") {
        patch.height_px = Math.round(Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, start.height + move.clientY - start.y)) / 10) * 10;
      }
      update(widget.id, patch);
    };
    const onUp = () => {
      setResizing(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  const loadCharts = () =>
    listGoalCharts()
      .then((result) => {
        setCharts(result);
        setError(null);
      })
      .catch((reason) => {
        // O resto do painel continua a funcionar sem os gráficos de metas.
        setCharts((current) => current ?? []);
        setError(errorMessage(reason, "Não foi possível carregar os gráficos."));
      });

  useEffect(() => {
    void loadCharts();
    getPerformanceDashboard()
      .then((result) => setSaved(result.widgets))
      .catch(() => setSaved(null));
  }, []);
  useEffect(() => {
    if (canManage) listInstallers().then(setInstallers).catch(() => setInstallers([]));
  }, [canManage]);

  const chartById = useMemo(() => new Map((charts ?? []).map((chart) => [chart.id, chart])), [charts]);
  const current = useMemo(() => {
    if (!charts || saved === undefined) return null;
    const base = draft ?? saved ?? defaultWidgets(charts);
    // Gráficos entretanto apagados desaparecem do painel.
    return base.filter((widget) => widget.kind !== "goal_chart" || (widget.chart_id && chartById.has(widget.chart_id)));
  }, [charts, saved, draft, chartById]);

  const hidden = useMemo(() => {
    if (!current || !charts) return [];
    const usedKinds = new Set(current.map((widget) => widget.kind));
    const usedCharts = new Set(current.map((widget) => widget.chart_id).filter(Boolean));
    return [
      ...FIXED_KINDS.filter((kind) => !usedKinds.has(kind)).map((kind) => ({ key: kind, label: WIDGET_LABELS[kind] })),
      ...charts.filter((chart) => !usedCharts.has(chart.id)).map((chart) => ({ key: `chart:${chart.id}`, label: `Gráfico: ${chart.title}` })),
    ];
  }, [current, charts]);

  const update = (id: string, patch: Partial<DashboardWidget>) =>
    setDraft((list) => (list ?? current ?? []).map((widget) => (widget.id === id ? { ...widget, ...patch } : widget)));
  const updateSettings = (id: string, patch: Record<string, string | boolean>) =>
    setDraft((list) =>
      (list ?? current ?? []).map((widget) => (widget.id === id ? { ...widget, settings: { ...(widget.settings ?? {}), ...patch } } : widget)),
    );
  const remove = (id: string) => setDraft((list) => (list ?? current ?? []).filter((widget) => widget.id !== id));
  const move = (id: string, delta: number) =>
    setDraft((list) => {
      const items = list ?? current ?? [];
      const index = items.findIndex((widget) => widget.id === id);
      const target = Math.max(0, Math.min(items.length - 1, index + delta));
      return index === target ? items : moveItem(items, index, target);
    });

  function add(key: string) {
    if (!key) return;
    if (key === "new-chart") {
      setEditingChart("new");
      return;
    }
    const widget: DashboardWidget = key.startsWith("chart:")
      ? { id: `chart-${key.slice(6)}`, kind: "goal_chart", chart_id: key.slice(6), width: 2, height: "m" }
      : { id: key, kind: key as DashboardWidgetKind, width: 4, height: "m" };
    setDraft((list) => [...(list ?? current ?? []), widget]);
  }

  function startDrag(event: ReactPointerEvent<HTMLElement>, widget: DashboardWidget) {
    if (event.button !== 0) return;
    const item = (event.currentTarget as HTMLElement).closest<HTMLElement>(".perf-dash__item");
    if (!item) return;
    event.preventDefault();
    const rect = item.getBoundingClientRect();
    const state = {
      id: widget.id,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      x: event.clientX,
      y: event.clientY,
      width: rect.width,
      height: rect.height,
    };
    setDrag(state);

    const onMove = (move: PointerEvent) => {
      setDrag((current) => (current ? { ...current, x: move.clientX, y: move.clientY } : current));
      // Perto do topo/fundo do ecrã, a página desliza.
      if (move.clientY < 70) window.scrollBy(0, -18);
      else if (move.clientY > window.innerHeight - 70) window.scrollBy(0, 18);
      // O bloco sob o cursor indica o novo lugar (antes ou depois, pela metade).
      const target = (typeof document.elementsFromPoint === "function" ? document.elementsFromPoint(move.clientX, move.clientY) : [])
        .map((element) => (element as HTMLElement).closest?.<HTMLElement>("[data-widget]"))
        .find((element): element is HTMLElement => Boolean(element) && element!.dataset.widget !== widget.id && !element!.classList.contains("perf-dash__ghost"));
      if (!target) return;
      const targetRect = target.getBoundingClientRect();
      const after = move.clientX > targetRect.left + targetRect.width / 2;
      const targetId = target.dataset.widget;
      setDraft((list) => {
        const items = list ?? [];
        const from = items.findIndex((w) => w.id === widget.id);
        const without = items.filter((w) => w.id !== widget.id);
        const targetIndex = without.findIndex((w) => w.id === targetId);
        if (from < 0 || targetIndex < 0) return list;
        const insertAt = targetIndex + (after ? 1 : 0);
        if (insertAt === from) return list;
        const next = [...without];
        next.splice(insertAt, 0, items[from]);
        return next;
      });
    };
    const onUp = () => {
      setDrag(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  const renderBody = (widget: DashboardWidget, height: number) => {
    const chart = widget.chart_id ? chartById.get(widget.chart_id) : undefined;
    return chart ? (
      <ChartCard chart={chart} canManage={false} onEdit={() => setEditingChart(chart)} onDeleted={() => void loadCharts()} />
    ) : (
      renderWidget({ widget, height, editing })
    );
  };

  async function removeChart(chart: GoalChart) {
    if (!window.confirm(`Apagar o gráfico «${chart.title}» para todos?`)) return;
    try {
      await deleteGoalChart(chart.id);
      setDraft((list) => (list ?? current ?? []).filter((widget) => widget.chart_id !== chart.id));
      void loadCharts();
      notify("Gráfico apagado.", "success");
    } catch (reason) {
      notify(errorMessage(reason, "Não foi possível apagar o gráfico."), "error");
    }
  }

  async function save() {
    if (!draft) return;
    setSaving(true);
    try {
      const result = await savePerformanceDashboard(draft);
      setSaved(result.widgets);
      setDraft(null);
      notify("Painel guardado para todos.", "success");
    } catch (reason) {
      notify(errorMessage(reason, "Não foi possível guardar o painel."), "error");
    } finally {
      setSaving(false);
    }
  }

  async function reset() {
    if (!window.confirm("Repor a disposição original do painel para todos?")) return;
    try {
      await resetPerformanceDashboard();
      setSaved(null);
      setDraft(null);
      notify("Painel reposto.", "success");
    } catch (reason) {
      notify(errorMessage(reason, "Não foi possível repor o painel."), "error");
    }
  }

  if (!current) return <LoadingState rows={4} />;

  return (
    <section className={`perf-dash-wrap${editing ? " perf-dash-wrap--editing" : ""}`} aria-label="Painel de metas">
      {canManage && (
        <div className="perf-dash__bar" role="toolbar" aria-label="Edição do painel">
          {editing ? (
            <>
              <span className="perf-dash__hint">
                <Icon name="info" size={14} /> Arraste os blocos para os mudar de lugar; use as opções de cada bloco para o tamanho e o conteúdo.
              </span>
              <select className="select perf-dash__add" aria-label="Adicionar ao painel" value="" onChange={(event) => add(event.target.value)}>
                <option value="">+ Adicionar…</option>
                <option value="new-chart">Novo gráfico…</option>
                {hidden.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label}
                  </option>
                ))}
              </select>
              <button type="button" className="btn btn--sm btn--ghost" onClick={() => void reset()}>
                Repor original
              </button>
              <button type="button" className="btn btn--sm" onClick={() => setDraft(null)}>
                Cancelar
              </button>
              <button type="button" className="btn btn--sm btn--primary" onClick={() => void save()} disabled={saving}>
                {saving ? "A guardar…" : "Guardar painel"}
              </button>
            </>
          ) : (
            <button type="button" className="btn btn--sm" onClick={() => setDraft(current)}>
              <Icon name="wrench" size={14} /> Editar painel
            </button>
          )}
        </div>
      )}

      {error && <Alert tone="warning">{error}</Alert>}
      {notice}
      <div className="perf-dash" ref={gridRef}>
        {current.map((widget, index) => {
          const height = widgetHeight(widget);
          const chart = widget.chart_id ? chartById.get(widget.chart_id) : undefined;
          const title = chart ? chart.title : WIDGET_LABELS[widget.kind];
          if (drag?.id === widget.id) {
            // Lugar onde o bloco vai ficar ao largar.
            return (
              <div
                key={widget.id}
                className="perf-dash__placeholder"
                style={{ gridColumn: `span ${widget.width}`, height: drag.height }}
                data-testid="perf-widget"
                data-widget={widget.id}
                aria-hidden="true"
              />
            );
          }
          return (
            <div
              key={widget.id}
              className={`perf-dash__item${resizing === widget.id ? " perf-dash__item--resizing" : ""}${widget.height_px ? " perf-dash__item--fixed-h" : ""}`}
              style={{ gridColumn: `span ${widget.width}`, ["--perf-h" as string]: `${height}px` }}
              data-testid="perf-widget"
              data-widget={widget.id}
            >
              {editing && (
                <div className="perf-dash__controls" aria-label={`Opções de ${title}`} role="group">
                  <span
                    className="perf-dash__handle"
                    title="Arraste para mudar de lugar"
                    aria-label={`Arrastar ${title}`}
                    onPointerDown={(event) => startDrag(event, widget)}
                  >
                    ⠿
                  </span>
                  <strong className="perf-dash__title perf-dash__title--grab" onPointerDown={(event) => startDrag(event, widget)}>
                    {title}
                  </strong>
                  <button type="button" className="btn btn--sm btn--ghost" aria-label={`Mover ${title} para trás`} disabled={index === 0} onClick={() => move(widget.id, -1)}>
                    ←
                  </button>
                  <button type="button" className="btn btn--sm btn--ghost" aria-label={`Mover ${title} para a frente`} disabled={index === current.length - 1} onClick={() => move(widget.id, 1)}>
                    →
                  </button>
                  <label className="perf-dash__field">
                    Largura
                    <select className="select" aria-label={`Largura de ${title}`} value={widget.width} onChange={(event) => update(widget.id, { width: Number(event.target.value) as DashboardWidget["width"] })}>
                      {([1, 2, 3, 4] as const).map((value) => (
                        <option key={value} value={value}>
                          {WIDTH_LABELS[value]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="perf-dash__field">
                    Altura
                    <select className="select" aria-label={`Altura de ${title}`} value={widget.height_px ? "custom" : widget.height} onChange={(event) => update(widget.id, { height: event.target.value as DashboardWidget["height"], height_px: null })}>
                      {widget.height_px ? <option value="custom">{widget.height_px} px</option> : null}
                      {(["s", "m", "l"] as const).map((value) => (
                        <option key={value} value={value}>
                          {HEIGHT_LABELS[value]}
                        </option>
                      ))}
                    </select>
                  </label>
                  {widget.kind === "kwp_cumulative" && (
                    <>
                      <label className="perf-dash__field">
                        Mostrar
                        <select
                          className="select"
                          aria-label={`Valor de ${title}`}
                          value={String(widget.settings?.metric ?? "kwp")}
                          onChange={(event) => updateSettings(widget.id, { metric: event.target.value })}
                        >
                          <option value="kwp">kWp</option>
                          <option value="installations">Instalações</option>
                        </select>
                      </label>
                      <label className="perf-dash__check">
                        <input
                          type="checkbox"
                          checked={widget.settings?.show_target !== false}
                          onChange={(event) => updateSettings(widget.id, { show_target: event.target.checked })}
                        />
                        Linha da meta
                      </label>
                    </>
                  )}
                  {chart && (
                    <>
                      <button type="button" className="btn btn--sm" onClick={() => setEditingChart(chart)}>
                        Tipo e filtros…
                      </button>
                      <button type="button" className="btn btn--sm btn--ghost" onClick={() => void removeChart(chart)}>
                        Apagar gráfico
                      </button>
                    </>
                  )}
                  <button type="button" className="btn btn--sm btn--ghost perf-dash__remove" aria-label={`Esconder ${title}`} title="Esconder do painel" onClick={() => remove(widget.id)}>
                    ×
                  </button>
                </div>
              )}
              {editing && (
                <>
                  <span
                    className="perf-dash__resize perf-dash__resize--right"
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`Esticar ou encolher a largura de ${title}`}
                    title="Arraste para esticar ou encolher a largura"
                    onPointerDown={(event) => startResize(event, widget, "width")}
                  />
                  <span
                    className="perf-dash__resize perf-dash__resize--bottom"
                    role="separator"
                    aria-orientation="horizontal"
                    aria-label={`Esticar ou encolher a altura de ${title}`}
                    title="Arraste para esticar ou encolher a altura"
                    onPointerDown={(event) => startResize(event, widget, "height")}
                  />
                  <span
                    className="perf-dash__resize perf-dash__resize--corner"
                    aria-label={`Esticar ou encolher ${title}`}
                    title="Arraste para esticar ou encolher"
                    onPointerDown={(event) => startResize(event, widget, "both")}
                  />
                </>
              )}
              <div className="perf-dash__body">{renderBody(widget, height)}</div>
            </div>
          );
        })}
      </div>

      {drag &&
        (() => {
          const widget = current.find((item) => item.id === drag.id);
          if (!widget) return null;
          return (
            <div
              className="perf-dash__ghost perf-dash__item"
              style={{
                left: drag.x - drag.offsetX,
                top: drag.y - drag.offsetY,
                width: drag.width,
                height: drag.height,
                ["--perf-h" as string]: `${widgetHeight(widget)}px`,
              }}
              aria-hidden="true"
            >
              <div className="perf-dash__body">{renderBody(widget, widgetHeight(widget))}</div>
            </div>
          );
        })()}

      {editingChart && (
        <ChartBuilderModal
          chart={editingChart === "new" ? null : editingChart}
          people={people}
          installers={installers}
          onClose={() => setEditingChart(null)}
          onSaved={(savedChart) => {
            const isNew = editingChart === "new";
            setEditingChart(null);
            void loadCharts();
            if (isNew) {
              setDraft((list) => [
                ...(list ?? current ?? []),
                { id: `chart-${savedChart.id}`, kind: "goal_chart", chart_id: savedChart.id, width: 2, height: "m" },
              ]);
            }
          }}
        />
      )}
    </section>
  );
}
