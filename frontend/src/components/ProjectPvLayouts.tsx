import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { errorMessage } from "../api/client";
import { getProjectPvLayout, ProjectPvLayout } from "../features/pvLayout/api";
import Icon from "./Icon";
import { Card, EmptyState, ErrorState, LoadingState } from "./ui";
import "../pages/PvLayout.css";

function formatKwp(kwp: number): string {
  return `${kwp.toLocaleString("pt-PT", { maximumFractionDigits: 2 })} kWp`;
}

function formatUpdated(ms: number): string | null {
  if (!ms) return null;
  return new Date(ms).toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Separador "Layout FV" da obra: os layouts guardados e o botão para abrir a ferramenta. */
export default function ProjectPvLayouts({ projectId }: { projectId: string }) {
  const [data, setData] = useState<ProjectPvLayout | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    getProjectPvLayout(projectId)
      .then(setData)
      .catch((err) => setError(errorMessage(err)));
  }, [projectId]);
  useEffect(load, [load]);

  const openLink = (
    <Link to={`/projects/${projectId}/layout-fv`} className="btn btn--primary">
      <Icon name="sun" size={16} /> {data && data.records.length ? "Abrir Layout FV" : "Criar layout"}
    </Link>
  );

  return (
    <Card title="Layout FV" icon="sun" actions={data ? openLink : undefined}>
      {error && <ErrorState message={error} onRetry={load} />}
      {!error && !data && <LoadingState label="A carregar os layouts…" rows={2} />}
      {data && data.records.length === 0 && (
        <EmptyState
          icon="sun"
          title="Ainda não há layout para esta obra"
          text={
            data.can_edit
              ? "Abra o Layout FV, cole a vista de satélite do local e desenhe a implantação. Fica guardado aqui, na obra."
              : "Quando o PM da obra fizer o layout, aparece aqui."
          }
        />
      )}
      {data && data.records.length > 0 && (
        <ul className="pv-layout-list" aria-label="Layouts desta obra">
          {data.records.map((rec) => (
            <li key={rec.id} className="pv-layout-list__item">
              {rec.thumb ? (
                <img className="pv-layout-list__thumb" src={rec.thumb} alt="" />
              ) : (
                <span className="pv-layout-list__thumb pv-layout-list__thumb--empty" aria-hidden="true">
                  <Icon name="sun" size={20} />
                </span>
              )}
              <div>
                <div className="pv-layout-list__name">{rec.name || "Layout"}</div>
                <div className="pv-layout-list__meta">
                  {rec.mods} módulos · {formatKwp(rec.kwp)}
                  {formatUpdated(rec.updated) && <> · alterado em {formatUpdated(rec.updated)}</>}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
