import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  createGoalChart,
  deleteGoalChart,
  errorMessage,
  getGoalChartData,
  GoalChart,
  GoalChartConfig,
  GoalChartData,
  GoalChartGroup,
  GoalChartMetric,
  GoalChartType,
  Installer,
  listGoalCharts,
  listInstallers,
  Person,
  previewGoalChart,
  updateGoalChart,
} from "../api/client";
import GoalChartView from "./GoalChartView";
import Icon from "./Icon";
import { useLifecycleStatuses } from "./LifecycleStatus";
import { useToast } from "./Toast";
import { Alert, Card, EmptyState, ErrorState, LoadingState, Modal } from "./ui";

// Visualizações de objetivos configuráveis: tipo de gráfico, métrica,
// agrupamento e filtros pelas características dos projetos. Só o Chefe de
// Operações e o Administrador (performance.manage_goals) criam/editam; os dados
// respeitam sempre a visibilidade de quem vê.

export const CHART_TYPE_LABELS: Record<GoalChartType, string> = {
  bar: "Barras",
  line: "Linha",
  scatter: "Dispersão",
  pie: "Circular",
};
const METRIC_LABELS: Record<GoalChartMetric, string> = { projects: "N.º de projetos", kwp: "Potência (kWp)" };
const GROUP_LABELS: Record<GoalChartGroup, string> = {
  lifecycle_status: "Estado do projeto",
  construction_year: "Ano de construção",
  installer: "Instalador",
  pm: "PM",
};
const NO_VALUE = "__none__";

const DEFAULT_CONFIG: GoalChartConfig = {
  chart_type: "bar",
  metric: "projects",
  group_by: "lifecycle_status",
  filters: { lifecycle_statuses: [], construction_years: [], installer_ids: [], pm_person_ids: [], active: "active", cumulative: false },
};

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

function FilterChecks<T extends string | number>({
  legend,
  options,
  selected,
  onChange,
}: {
  legend: string;
  options: { value: T; label: string }[];
  selected: T[];
  onChange: (next: T[]) => void;
}) {
  return (
    <fieldset className="gc-filter-group span-2">
      <legend>
        {legend} <span className="small muted">{selected.length === 0 ? "(todos)" : `(${selected.length})`}</span>
      </legend>
      {options.length === 0 && <span className="small muted">Sem opções.</span>}
      {options.map((option) => (
        <label key={String(option.value)} className="checkbox small">
          <input type="checkbox" checked={selected.includes(option.value)} onChange={() => onChange(toggle(selected, option.value))} />
          {option.label}
        </label>
      ))}
    </fieldset>
  );
}

export function ChartBuilderModal({
  chart,
  people,
  installers,
  onClose,
  onSaved,
}: {
  chart: GoalChart | null;
  people: Person[];
  installers: Installer[];
  onClose: () => void;
  onSaved: (chart: GoalChart) => void;
}) {
  const { notify } = useToast();
  const statuses = useLifecycleStatuses();
  const [title, setTitle] = useState(chart?.title ?? "");
  const [config, setConfig] = useState<GoalChartConfig>(() =>
    chart
      ? { chart_type: chart.chart_type, metric: chart.metric, group_by: chart.group_by, filters: { ...chart.filters } }
      : DEFAULT_CONFIG,
  );
  const [preview, setPreview] = useState<GoalChartData | null>(null);
  const [years, setYears] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const handle = window.setTimeout(() => {
      previewGoalChart(config)
        .then((data) => {
          if (cancelled) return;
          setPreview(data);
          setYears((current) => [...new Set([...current, ...data.available_years])].sort((a, b) => a - b));
        })
        .catch((reason) => !cancelled && setError(errorMessage(reason, "Não foi possível pré-visualizar o gráfico.")));
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [config]);

  const setFilters = (patch: Partial<GoalChartConfig["filters"]>) =>
    setConfig((current) => ({ ...current, filters: { ...current.filters, ...patch } }));

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) {
      setError("Dê um nome à visualização.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = chart
        ? await updateGoalChart(chart.id, { ...config, title: title.trim() })
        : await createGoalChart({ ...config, title: title.trim() });
      notify(chart ? "Visualização atualizada." : "Visualização criada.", "success");
      onSaved(saved);
    } catch (reason) {
      setError(errorMessage(reason, "Não foi possível guardar a visualização."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={chart ? "Editar visualização" : "Nova visualização"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" form="goal-chart-form" className="btn btn--primary" disabled={saving}>
            {saving ? "A guardar…" : "Guardar"}
          </button>
        </>
      }
    >
      <form id="goal-chart-form" className="form-grid" onSubmit={handleSubmit}>
        {error && (
          <div className="span-2">
            <Alert tone="danger">{error}</Alert>
          </div>
        )}
        <div className="field span-2">
          <label htmlFor="gc-title">Nome *</label>
          <input id="gc-title" className="input" maxLength={160} placeholder="Ex.: kWp construídos por ano" value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="gc-type">Tipo de gráfico</label>
          <select id="gc-type" className="select" value={config.chart_type} onChange={(e) => setConfig({ ...config, chart_type: e.target.value as GoalChartType })}>
            {Object.entries(CHART_TYPE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="gc-metric">Valor</label>
          <select id="gc-metric" className="select" value={config.metric} onChange={(e) => setConfig({ ...config, metric: e.target.value as GoalChartMetric })}>
            {Object.entries(METRIC_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="gc-group">Agrupar por</label>
          <select id="gc-group" className="select" value={config.group_by} onChange={(e) => setConfig({ ...config, group_by: e.target.value as GoalChartGroup })}>
            {Object.entries(GROUP_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="gc-active">Projetos</label>
          <select id="gc-active" className="select" value={config.filters.active} onChange={(e) => setFilters({ active: e.target.value as "active" | "all" })}>
            <option value="active">Só ativos</option>
            <option value="all">Ativos e inativos</option>
          </select>
        </div>
        {config.group_by === "construction_year" && (
          <fieldset className="gc-filter-group span-2">
            <legend>Período</legend>
            <label className="checkbox small">
              <input
                type="radio"
                name="gc-period"
                checked={!config.filters.cumulative}
                onChange={() => setFilters({ cumulative: false })}
              />
              Valor de cada ano
            </label>
            <label className="checkbox small">
              <input
                type="radio"
                name="gc-period"
                checked={Boolean(config.filters.cumulative)}
                onChange={() => setFilters({ cumulative: true })}
              />
              Acumulado desde o primeiro ano até hoje
            </label>
          </fieldset>
        )}
        <FilterChecks
          legend="Estado"
          options={[...statuses.map((s) => ({ value: s.code, label: s.label })), { value: NO_VALUE, label: "Sem estado" }]}
          selected={config.filters.lifecycle_statuses}
          onChange={(lifecycle_statuses) => setFilters({ lifecycle_statuses })}
        />
        <FilterChecks
          legend="Ano de construção"
          options={years.map((year) => ({ value: year, label: String(year) }))}
          selected={config.filters.construction_years}
          onChange={(construction_years) => setFilters({ construction_years })}
        />
        <FilterChecks
          legend="Instalador"
          options={[...installers.map((i) => ({ value: i.id, label: i.name })), { value: NO_VALUE, label: "Sem instalador" }]}
          selected={config.filters.installer_ids}
          onChange={(installer_ids) => setFilters({ installer_ids })}
        />
        <FilterChecks
          legend="PM"
          options={[...people.filter((p) => p.is_active).map((p) => ({ value: p.id, label: p.display_name })), { value: NO_VALUE, label: "Sem PM" }]}
          selected={config.filters.pm_person_ids}
          onChange={(pm_person_ids) => setFilters({ pm_person_ids })}
        />
        <div className="span-2">
          <div className="small muted" style={{ marginBottom: 6 }}>
            Pré-visualização{preview ? ` · ${preview.project_count} projeto${preview.project_count === 1 ? "" : "s"}` : ""}
          </div>
          {preview ? (
            <GoalChartView data={preview} type={config.chart_type} metric={config.metric} title={title || "Pré-visualização"} />
          ) : (
            <LoadingState rows={2} />
          )}
        </div>
      </form>
    </Modal>
  );
}

export function ChartCard({
  chart,
  canManage,
  onEdit,
  onDeleted,
}: {
  chart: GoalChart;
  canManage: boolean;
  onEdit: () => void;
  onDeleted: () => void;
}) {
  const { notify } = useToast();
  const [data, setData] = useState<GoalChartData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    getGoalChartData(chart.id)
      .then(setData)
      .catch((reason) => setError(errorMessage(reason, "Não foi possível carregar o gráfico.")));
  }, [chart.id]);

  useEffect(load, [load, chart.updated_at]);

  async function handleDelete() {
    if (!window.confirm(`Apagar a visualização «${chart.title}»?`)) return;
    try {
      await deleteGoalChart(chart.id);
      notify("Visualização apagada.", "success");
      onDeleted();
    } catch (reason) {
      notify(errorMessage(reason, "Não foi possível apagar a visualização."), "error");
    }
  }

  const cumulative = chart.group_by === "construction_year" && chart.filters.cumulative;
  const subtitle = `${CHART_TYPE_LABELS[chart.chart_type]} · ${METRIC_LABELS[chart.metric]} ${
    cumulative ? "acumulado desde o primeiro ano" : `por ${GROUP_LABELS[chart.group_by].toLowerCase()}`
  }`;
  return (
    <Card
      title={chart.title}
      icon="activity"
      actions={
        canManage && (
          <span style={{ display: "inline-flex", gap: 6 }}>
            <button type="button" className="btn btn--sm btn--ghost" aria-label={`Editar ${chart.title}`} onClick={onEdit}>
              Editar
            </button>
            <button type="button" className="btn btn--sm btn--ghost" aria-label={`Apagar ${chart.title}`} onClick={() => void handleDelete()}>
              Apagar
            </button>
          </span>
        )
      }
    >
      <p className="small muted" style={{ marginTop: 0 }}>
        {subtitle}
        {data && ` · ${data.project_count} projeto${data.project_count === 1 ? "" : "s"}`}
      </p>
      {error && <ErrorState message={error} onRetry={load} />}
      {!error && data === null && <LoadingState rows={3} />}
      {data && <GoalChartView data={data} type={chart.chart_type} metric={chart.metric} title={chart.title} />}
    </Card>
  );
}

export default function GoalCharts({ canManage, people }: { canManage: boolean; people: Person[] }) {
  const [charts, setCharts] = useState<GoalChart[] | null>(null);
  const [installers, setInstallers] = useState<Installer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<GoalChart | "new" | null>(null);

  const load = useCallback(() => {
    setError(null);
    listGoalCharts()
      .then(setCharts)
      .catch((reason) => setError(errorMessage(reason, "Não foi possível carregar as visualizações.")));
  }, []);

  useEffect(load, [load]);
  useEffect(() => {
    if (canManage) listInstallers().then(setInstallers).catch(() => setInstallers([]));
  }, [canManage]);

  return (
    <section className="section-gap" aria-label="Visualizações de objetivos">
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12 }}>
        <h2 style={{ margin: 0, fontSize: "1.1rem" }}>Visualizações de objetivos</h2>
        {canManage && (
          <button type="button" className="btn btn--primary btn--sm" style={{ marginLeft: "auto" }} onClick={() => setEditing("new")}>
            <Icon name="plus" size={16} /> Nova visualização
          </button>
        )}
      </div>
      {error && <ErrorState message={error} onRetry={load} />}
      {!error && charts === null && <LoadingState rows={3} />}
      {charts && charts.length === 0 && (
        <div className="card">
          <EmptyState
            compact
            icon="activity"
            title="Ainda não há visualizações."
            text={canManage ? "Crie gráficos de barras, linha, dispersão ou circulares, filtrados pelas características dos projetos." : undefined}
          />
        </div>
      )}
      {charts && charts.length > 0 && (
        <div className="gc-grid-cards">
          {charts.map((chart) => (
            <ChartCard key={chart.id} chart={chart} canManage={canManage} onEdit={() => setEditing(chart)} onDeleted={load} />
          ))}
        </div>
      )}
      {editing && (
        <ChartBuilderModal
          chart={editing === "new" ? null : editing}
          people={people}
          installers={installers}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </section>
  );
}
