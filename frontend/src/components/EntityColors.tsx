// Cores globais de PMs e instaladores. Só quem tem `entity_color.manage` vê os
// botões; o servidor volta a validar cada pedido.
import { ReactNode, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { errorMessage } from "../api/client";
import { useSession } from "../session/SessionContext";
import { entityTones, EntityPalette } from "../theme/elements";
import {
  EntityColorTarget,
  entityStyle,
  EntityKind,
  listEntityColorTargets,
  resetEntityColor,
  saveEntityColor,
  useEntityColor,
} from "../theme/entityColors";
import ColorField from "./ColorField";
import Icon from "./Icon";
import { useToast } from "./Toast";
import { Alert, EmptyState, initials, LoadingState, Modal } from "./ui";
import "./EntityColors.css";

const PRESETS = [
  ["Verde", "#1e7a4b"],
  ["Petróleo", "#0f766e"],
  ["Azul", "#1d4ed8"],
  ["Azul-claro", "#7dd3fc"],
  ["Roxo", "#6d28d9"],
  ["Rosa", "#db2777"],
  ["Vermelho", "#b91c1c"],
  ["Laranja", "#ea580c"],
  ["Amarelo", "#facc15"],
  ["Lima", "#a3e635"],
  ["Castanho", "#78350f"],
  ["Grafite", "#374151"],
] as const;

const KIND_LABEL: Record<EntityKind, string> = { person: "PM", installer: "Instalador" };

function Preview({ target, color }: { target: EntityColorTarget; color: EntityPalette | null }) {
  return (
    <div className="entity-preview" aria-label="Pré-visualização">
      {(["light", "dark"] as const).map((mode) => (
        <div key={mode} className={`entity-preview__side entity-preview__side--${mode}`}>
          <span className="entity-preview__mode">{mode === "light" ? "Modo claro" : "Modo escuro"}</span>
          {color ? (
            <span className="entity-preview__row" style={entityStyle(color)}>
              <span className="avatar avatar--sm entity-colored" aria-hidden="true">
                {initials(target.name)}
              </span>
              <span className="entity-tag entity-colored">{target.name}</span>
            </span>
          ) : (
            <span className="entity-preview__row">Cor original de {target.name}</span>
          )}
        </div>
      ))}
    </div>
  );
}

export function EntityColorModal({ target, onClose }: { target: EntityColorTarget; onClose: () => void }) {
  const saved = useEntityColor(target.kind, target.id);
  const { notify } = useToast();
  const [draft, setDraft] = useState<EntityPalette | null>(saved && { background: saved.background, text: saved.text, border: saved.border });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tones = draft && entityTones(draft);

  const patch = (change: Partial<EntityPalette>) =>
    setDraft((current) => ({ background: "#1e7a4b", text: null, border: null, ...current, ...change }));

  async function save() {
    setBusy(true);
    setError(null);
    try {
      if (draft) await saveEntityColor(target, draft);
      else await resetEntityColor(target);
      notify(draft ? `Cor de «${target.name}» guardada.` : `«${target.name}» voltou à cor original.`, "success");
      onClose();
    } catch (reason) {
      setError(errorMessage(reason, "Não foi possível guardar a cor."));
      setBusy(false);
    }
  }

  const unchanged = (draft === null && saved === null) || (draft && saved && draft.background === saved.background && draft.text === saved.text && draft.border === saved.border);

  return (
    <Modal
      title={`Cores — ${target.name}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn--ghost entity-colors__reset" disabled={busy || draft === null} onClick={() => setDraft(null)}>
            Repor cor original
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className="btn btn--primary" disabled={busy || Boolean(unchanged)} onClick={() => void save()}>
            {busy ? "A guardar…" : "Guardar"}
          </button>
        </>
      }
    >
      {error && <Alert tone="danger">{error}</Alert>}
      <p className="muted small">Esta cor é igual para toda a gente, em todas as vistas. Só muda depois de guardar.</p>
      <div className="entity-colors__presets" role="group" aria-label="Cores sugeridas">
        {PRESETS.map(([label, color]) => (
          <button
            key={color}
            type="button"
            className="entity-colors__preset"
            style={{ background: color }}
            aria-label={label}
            aria-pressed={draft?.background === color}
            title={label}
            onClick={() => patch({ background: color })}
          />
        ))}
      </div>
      <ColorField label="Fundo" value={draft?.background ?? null} fallback="#1e7a4b" emptyLabel="Original" onChange={(background) => (background ? patch({ background }) : setDraft(null))} />
      <ColorField
        label="Texto"
        hint="Automático: claro ou escuro, o que se ler melhor."
        value={draft?.text ?? null}
        fallback={tones?.text ?? "#ffffff"}
        emptyLabel="Automático"
        note={tones?.adjusted ? "Pouco contraste com o fundo: o texto aparece num tom ajustado para se ler." : null}
        onChange={(text) => (text || draft ? patch({ text }) : undefined)}
      />
      <ColorField
        label="Contorno"
        value={draft?.border ?? null}
        fallback={tones?.border ?? "#125c37"}
        emptyLabel="Automático"
        onChange={(border) => (border || draft ? patch({ border }) : undefined)}
      />
      <Preview target={target} color={draft} />
    </Modal>
  );
}

/** Botão «Cores» ao lado da edição de um PM ou instalador. */
export function EntityColorButton({
  kind,
  id,
  name,
  compact = false,
  onOpen,
}: {
  kind: EntityKind;
  id: string | null;
  name: string | null;
  compact?: boolean;
  /** Para botões dentro de um painel que se fecha: quem o abriu mostra a janela. */
  onOpen?: (target: EntityColorTarget) => void;
}) {
  const { can } = useSession();
  const [open, setOpen] = useState(false);
  if (!id || !name || !can("entity_color.manage")) return null;
  const target: EntityColorTarget = { kind, id, name, is_active: true };
  return (
    <>
      <button
        type="button"
        className={`btn btn--sm btn--ghost ${compact ? "entity-colors__compact" : ""}`}
        aria-label={`Cores de ${name}`}
        title={`Personalizar as cores de ${name}`}
        onClick={() => (onOpen ? onOpen(target) : setOpen(true))}
      >
        <Icon name="palette" size={15} />
        {!compact && " Cores"}
      </button>
      {open && createPortal(<EntityColorModal target={target} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function TargetRow({ target, onEdit }: { target: EntityColorTarget; onEdit: () => void }) {
  const color = useEntityColor(target.kind, target.id);
  return (
    <li className="entity-colors__item">
      <span className="entity-colors__name">
        {color ? (
          <span className="entity-tag entity-colored" style={entityStyle(color)}>
            {target.name}
          </span>
        ) : (
          target.name
        )}
        {!target.is_active && <span className="muted small"> (inativo)</span>}
      </span>
      <span className="muted small">{color ? color.background : "Original"}</span>
      <button type="button" className="btn btn--sm" aria-label={`Editar cores de ${target.name}`} onClick={onEdit}>
        <Icon name="palette" size={15} /> Editar
      </button>
    </li>
  );
}

/** Todos os PMs e instaladores num só sítio. */
export function EntityColorsManager({ onClose }: { onClose: () => void }) {
  const [targets, setTargets] = useState<EntityColorTarget[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<EntityColorTarget | null>(null);

  useEffect(() => {
    let cancelled = false;
    listEntityColorTargets()
      .then((rows) => !cancelled && setTargets(rows))
      .catch((reason) => !cancelled && setError(errorMessage(reason, "Não foi possível carregar os PMs e instaladores.")));
    return () => {
      cancelled = true;
    };
  }, []);

  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase("pt-PT");
    return (targets ?? []).filter((target) => !needle || target.name.toLocaleLowerCase("pt-PT").includes(needle));
  }, [targets, query]);

  const section = (kind: EntityKind, title: string): ReactNode => {
    const rows = visible.filter((target) => target.kind === kind);
    return (
      <section aria-label={title}>
        <h3 className="entity-colors__heading">{title}</h3>
        {rows.length === 0 ? (
          <EmptyState compact title={query ? "Nada encontrado." : `Sem ${KIND_LABEL[kind] === "PM" ? "PMs" : "instaladores"}.`} />
        ) : (
          <ul className="entity-colors__list">
            {rows.map((target) => (
              <TargetRow key={target.id} target={target} onEdit={() => setEditing(target)} />
            ))}
          </ul>
        )}
      </section>
    );
  };

  return (
    <>
      <Modal title="Cores de PMs e instaladores" size="xl" onClose={onClose} footer={<button type="button" className="btn" onClick={onClose}>Fechar</button>}>
        <p className="muted small">Estas cores são iguais para toda a gente: calendários, planeamentos, cartões, tabelas e listas.</p>
        {error && <Alert tone="danger">{error}</Alert>}
        {!error && targets === null && <LoadingState label="A carregar…" rows={4} />}
        {targets && (
          <>
            <input className="input entity-colors__search" type="search" aria-label="Procurar PM ou instalador" placeholder="Procurar…" value={query} onChange={(event) => setQuery(event.target.value)} />
            <div className="entity-colors__columns">
              {section("person", "PMs")}
              {section("installer", "Instaladores")}
            </div>
          </>
        )}
      </Modal>
      {editing && <EntityColorModal target={editing} onClose={() => setEditing(null)} />}
    </>
  );
}
