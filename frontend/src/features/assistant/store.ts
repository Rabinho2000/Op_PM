import { useSyncExternalStore } from "react";

/** Uma mensagem da conversa com o assistente (só no browser desta sessão). */
export interface AssistantEntry {
  id: string;
  role: "user" | "assistant";
  content: string;
  tools?: string[];
  error?: boolean;
}

const KEY = "op_pm_assistant_v1";
const MAX_ENTRIES = 60;

function read(): AssistantEntry[] {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? (parsed as AssistantEntry[]).slice(-MAX_ENTRIES) : [];
  } catch {
    return [];
  }
}

let entries: AssistantEntry[] = typeof window === "undefined" ? [] : read();
const listeners = new Set<() => void>();

function emit(next: AssistantEntry[]): void {
  entries = next.slice(-MAX_ENTRIES);
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(entries));
  } catch {
    // Sem armazenamento: a conversa só não sobrevive a um recarregamento.
  }
  listeners.forEach((l) => l());
}

export function useAssistantEntries(): AssistantEntry[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => entries,
    () => entries
  );
}

export function addAssistantEntry(entry: Omit<AssistantEntry, "id">): void {
  emit([...entries, { ...entry, id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}` }]);
}

export function clearAssistantEntries(): void {
  emit([]);
}

export function currentAssistantEntries(): AssistantEntry[] {
  return entries;
}
