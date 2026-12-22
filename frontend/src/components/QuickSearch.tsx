// Pesquisa rápida (Ctrl K / Cmd K): salta para uma página do menu ou para um
// projeto pelo nome. Usada nas formatações «Compacta» e «Navegação no topo»,
// mas o atalho funciona em qualquer formatação.
import { KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { listProjects, Project } from "../api/client";
import Icon, { IconName } from "./Icon";
import "./QuickSearch.css";

export interface QuickSearchPage {
  to: string;
  label: string;
  icon: IconName;
}

interface Result {
  key: string;
  label: string;
  hint: string;
  icon: IconName;
  to: string;
}

function normalize(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase("pt");
}

export function QuickSearchDialog({ pages, onClose }: { pages: QuickSearchPage[]; onClose: () => void }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    let cancelled = false;
    listProjects()
      .then((rows) => !cancelled && setProjects(rows))
      .catch(() => !cancelled && setProjects([]));
    return () => {
      cancelled = true;
    };
  }, []);

  const results = useMemo<Result[]>(() => {
    const q = normalize(query.trim());
    const pageResults = pages
      .filter((p) => !q || normalize(p.label).includes(q))
      .map((p) => ({ key: `page:${p.to}`, label: p.label, hint: "Página", icon: p.icon, to: p.to }));
    const projectResults = q
      ? (projects ?? [])
          .filter((p) => normalize([p.name, p.client_name, p.address].filter(Boolean).join(" ")).includes(q))
          .slice(0, 8)
          .map((p) => ({ key: `project:${p.id}`, label: p.name, hint: "Projeto", icon: "folder" as IconName, to: `/projects/${p.id}` }))
      : [];
    return [...pageResults.slice(0, q ? 6 : 8), ...projectResults];
  }, [pages, projects, query]);

  useEffect(() => setActive(0), [query]);

  function go(result: Result | undefined) {
    if (!result) return;
    onClose();
    navigate(result.to);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((i) => Math.min(i + 1, results.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      go(results[active]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  }

  return (
    <div className="quick-search__backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="quick-search" role="dialog" aria-modal="true" aria-label="Pesquisa rápida">
        <div className="quick-search__field">
          <Icon name="search" size={18} />
          <input
            ref={inputRef}
            type="search"
            aria-label="Procurar páginas e projetos"
            placeholder="Procurar páginas e projetos"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            role="combobox"
            aria-expanded="true"
            aria-controls="quick-search-results"
            aria-activedescendant={results[active] ? `qs-${active}` : undefined}
          />
          <kbd>Esc</kbd>
        </div>
        <ul id="quick-search-results" className="quick-search__results" role="listbox" aria-label="Resultados">
          {results.length === 0 && <li className="quick-search__empty">{projects === null && query ? "A procurar…" : "Sem resultados."}</li>}
          {results.map((r, i) => (
            <li
              key={r.key}
              id={`qs-${i}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? "is-active" : undefined}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                go(r);
              }}
            >
              <Icon name={r.icon} size={16} />
              <span className="quick-search__label">{r.label}</span>
              <span className="quick-search__hint">{r.hint}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Botão «Procurar… Ctrl K» para a barra de topo, com o atalho global. */
export default function QuickSearch({ pages }: { pages: QuickSearchPage[] }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <button type="button" className="quick-search__trigger" onClick={() => setOpen(true)} aria-label="Pesquisa rápida (Ctrl K)">
        <Icon name="search" size={15} />
        <span className="quick-search__trigger-text">Procurar…</span>
        <kbd>Ctrl K</kbd>
      </button>
      {open && <QuickSearchDialog pages={pages} onClose={() => setOpen(false)} />}
    </>
  );
}
