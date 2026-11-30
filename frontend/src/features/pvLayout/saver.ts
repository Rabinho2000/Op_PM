import { ApiError, errorMessage } from "../../api/client";
import { deletePvLayoutRecord, PvLayoutRecord, putPvLayoutRecord, putPvLayoutStorage } from "./api";

export type SaveStatus =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved"; at: Date }
  | { kind: "error"; message: string };

const DEBOUNCE_MS = 1500;
const RETRY_MS = 15000;

/** Erros que não passam com nova tentativa (sem permissão, grande demais, inválido). */
function isPermanent(err: unknown): boolean {
  return err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
}

/**
 * Junta as alterações que a ferramenta vai fazendo (ela grava a cada traço)
 * e envia-as à API em lotes, uma de cada vez. A imagem de fundo só segue
 * quando muda: nas outras gravações pede-se ao servidor que mantenha a sua.
 */
export class PvLayoutSaver {
  private storage: Record<string, string> | null = null;
  private records = new Map<string, PvLayoutRecord>();
  private deletes = new Set<string>();
  private savedImages = new Map<string, string | null>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;

  constructor(
    private readonly projectId: string,
    initialRecords: PvLayoutRecord[],
    private readonly onStatus: (status: SaveStatus) => void
  ) {
    for (const rec of initialRecords) this.savedImages.set(rec.id, rec.img ?? null);
  }

  setStorage(storage: Record<string, string>): void {
    this.storage = storage;
    this.schedule(DEBOUNCE_MS);
  }

  putRecord(record: PvLayoutRecord): void {
    this.deletes.delete(record.id);
    this.records.set(record.id, record);
    this.schedule(DEBOUNCE_MS);
  }

  deleteRecord(id: string): void {
    this.records.delete(id);
    this.deletes.add(id);
    this.schedule(DEBOUNCE_MS);
  }

  hasPending(): boolean {
    return this.hasPendingWork() || this.running !== null;
  }

  private hasPendingWork(): boolean {
    return this.storage !== null || this.records.size > 0 || this.deletes.size > 0;
  }

  /** Envia já o que estiver pendente (ao sair da página, por exemplo). */
  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.running) return this.running.then(() => this.flush());
    if (!this.hasPending()) return Promise.resolve();
    this.running = this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(ms: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, ms);
  }

  private async run(): Promise<void> {
    this.onStatus({ kind: "saving" });
    try {
      while (this.hasPendingWork()) {
        if (this.storage !== null) {
          const storage = this.storage;
          this.storage = null;
          try {
            await putPvLayoutStorage(this.projectId, storage);
          } catch (err) {
            if (this.storage === null && !isPermanent(err)) this.storage = storage;
            throw err;
          }
        }
        for (const id of Array.from(this.deletes)) {
          this.deletes.delete(id);
          try {
            await deletePvLayoutRecord(this.projectId, id);
            this.savedImages.delete(id);
          } catch (err) {
            if (!this.records.has(id) && !isPermanent(err)) this.deletes.add(id);
            throw err;
          }
        }
        for (const [id, record] of Array.from(this.records)) {
          this.records.delete(id);
          const img = record.img ?? null;
          const keepImage = img !== null && this.savedImages.get(id) === img;
          try {
            await putPvLayoutRecord(this.projectId, record, keepImage);
            this.savedImages.set(id, img);
          } catch (err) {
            if (!this.records.has(id) && !isPermanent(err)) this.records.set(id, record);
            throw err;
          }
        }
      }
      this.onStatus({ kind: "saved", at: new Date() });
    } catch (err) {
      this.onStatus({ kind: "error", message: errorMessage(err, "Sem ligação ao servidor.") });
      if (this.hasPendingWork()) this.schedule(RETRY_MS);
    }
  }
}
