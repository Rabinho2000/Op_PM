// Cores globais de PMs e instaladores (iguais para toda a gente). Carregam-se
// uma vez por sessão e ficam num único sítio, para todas as vistas mostrarem o
// mesmo. Sem cor definida, cada vista mantém o aspeto original.
import { CSSProperties, useSyncExternalStore } from "react";
import { apiDelete, apiGet, apiPut } from "../api/client";
import { entityTones, EntityPalette } from "./elements";

export type EntityKind = "person" | "installer";

export interface EntityColor extends EntityPalette {
  kind: EntityKind;
  id: string;
  name: string | null;
}

export interface EntityColorTarget {
  kind: EntityKind;
  id: string;
  name: string;
  is_active: boolean;
}

let colors: EntityColor[] = [];
const listeners = new Set<() => void>();

function publish(next: EntityColor[]) {
  colors = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function loadEntityColors(): Promise<void> {
  try {
    const rows = await apiGet<EntityColor[]>("/api/entity-colors");
    publish(Array.isArray(rows) ? rows : []);
  } catch {
    // Sem servidor: ficam as cores originais (ou as já carregadas).
  }
}

export function clearEntityColors(): void {
  if (colors.length > 0) publish([]);
}

export const listEntityColorTargets = () => apiGet<EntityColorTarget[]>("/api/entity-colors/targets");

const same = (a: { kind: EntityKind; id: string }, b: { kind: EntityKind; id: string }) => a.kind === b.kind && a.id === b.id;

export async function saveEntityColor(target: EntityColorTarget, color: EntityPalette): Promise<void> {
  const { background, text, border } = color;
  const saved = await apiPut<EntityColor>(`/api/entity-colors/${target.kind}/${target.id}`, { background, text, border });
  publish([...colors.filter((row) => !same(row, target)), saved]);
}

export async function resetEntityColor(target: EntityColorTarget): Promise<void> {
  await apiDelete(`/api/entity-colors/${target.kind}/${target.id}`);
  publish(colors.filter((row) => !same(row, target)));
}

/** Procura pelo id; só nas vistas que não recebem o id é que vale o nome, e
 *  apenas se não houver duas cores para o mesmo nome. */
export function findEntityColor(
  rows: EntityColor[],
  kind: EntityKind,
  id: string | null | undefined,
  name?: string | null,
): EntityColor | null {
  if (id) return rows.find((row) => row.kind === kind && row.id === id) ?? null;
  if (!name) return null;
  const matches = rows.filter((row) => row.kind === kind && row.name === name);
  return matches.length === 1 ? matches[0] : null;
}

export function useEntityColors(): EntityColor[] {
  return useSyncExternalStore(subscribe, () => colors);
}

export function useEntityColor(kind: EntityKind, id: string | null | undefined, name?: string | null): EntityColor | null {
  return findEntityColor(useEntityColors(), kind, id, name);
}

/** Variáveis para as classes .entity-colored / .entity-stripe (styles/elements.css). */
export function entityStyle(color: EntityPalette | null): CSSProperties | undefined {
  if (!color) return undefined;
  const { background, text, border } = entityTones(color);
  return { "--entity-bg": background, "--entity-text": text, "--entity-border": border } as CSSProperties;
}
