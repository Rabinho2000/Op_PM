import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { apiGet, errorMessage } from "../api/client";
import Icon from "../components/Icon";
import { Card, EmptyState, ErrorState, LoadingState, PageHeader } from "../components/ui";
import { listPvLayoutProjects, PvLayoutProjectSummary } from "../features/pvLayout/api";
import "./PvLayout.css";

interface ProjectOption {
  id: string;
  name: string;
  client_name?: string | null;
}

function normalise(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** Menu "Layout FV": obras que já têm layout e pesquisa para abrir qualquer outra. */
export default function PvLayouts() {
  const [items, setItems] = useState<PvLayoutProjectSummary[] | null>(null);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const load = useCallback(() => {
    setError(null);
    listPvLayoutProjects()
      .then(setItems)
      .catch((err) => setError(errorMessage(err)));
    apiGet<ProjectOption[]>("/api/projects?is_active=true")
      .then((list) => setProjects(Array.isArray(list) ? list : []))
      .catch(() => setProjects([]));
  }, []);
  useEffect(load, [load]);

  const matches = useMemo(() => {
    const q = normalise(query.trim());
    if (q.length < 2) return [];
    return projects
      .filter((p) => normalise(`${p.name} ${p.client_name ?? ""}`).includes(q))
      .slice(0, 8);
  }, [projects, query]);

  return (
    <div className="pv-layout-page">
      <PageHeader
        title="Layout FV"
        subtitle="Implantação dos painéis sobre a vista de satélite, guardada em cada obra."
      />
      <Card title="Abrir o layout de uma obra" icon="search">
        <div className="field">
          <label htmlFor="pv-layout-search">Obra</label>
          <input
          id="pv-layout-search"
          className="input"
          type="search"
          placeholder="Escreva o nome da obra ou do cliente"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoComplete="off"
          />
        </div>
        {matches.length > 0 && (
          <ul className="pv-layout-search" aria-label="Obras encontradas">
            {matches.map((p) => (
              <li key={p.id}>
                <Link to={`/projects/${p.id}/layout-fv`}>
                  <Icon name="sun" size={14} /> {p.name}
                  {p.client_name && <span className="pv-layout-search__client"> · {p.client_name}</span>}
                </Link>
              </li>
            ))}
          </ul>
        )}
        {query.trim().length >= 2 && matches.length === 0 && (
          <p className="pv-layout-hint">Nenhuma obra encontrada com esse nome.</p>
        )}
      </Card>

      <Card title="Obras com layout" icon="sun">
        {error && <ErrorState message={error} onRetry={load} />}
        {!error && !items && <LoadingState label="A carregar…" rows={3} />}
        {items && items.length === 0 && (
          <EmptyState icon="sun" title="Ainda nenhuma obra tem layout" text="Pesquise uma obra acima para criar o primeiro." />
        )}
        {items && items.length > 0 && (
          <ul className="pv-layout-cards">
            {items.map((item) => (
              <li key={item.project_id}>
                <Link to={`/projects/${item.project_id}/layout-fv`} className="pv-layout-card">
                  {item.thumb ? (
                    <img className="pv-layout-card__thumb" src={item.thumb} alt="" />
                  ) : (
                    <span className="pv-layout-card__thumb pv-layout-list__thumb--empty" aria-hidden="true">
                      <Icon name="sun" size={22} />
                    </span>
                  )}
                  <span className="pv-layout-card__body">
                    <span className="pv-layout-card__title">{item.project_name}</span>
                    {item.client_name && <span className="pv-layout-card__meta">{item.client_name}</span>}
                    <span className="pv-layout-card__meta">
                      {item.modules} módulos · {item.kwp.toLocaleString("pt-PT", { maximumFractionDigits: 2 })} kWp
                      {item.layouts > 1 && ` · ${item.layouts} layouts`}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
