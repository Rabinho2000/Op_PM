import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { errorMessage } from "../api/client";
import Icon from "../components/Icon";
import { Alert, ErrorState, LoadingState } from "../components/ui";
import { getProjectPvLayout, getPvLayoutTool, ProjectPvLayout, PvLayoutRecord, PvLayoutTool } from "../features/pvLayout/api";
import { PvLayoutSaver, SaveStatus } from "../features/pvLayout/saver";
import "./PvLayout.css";

const SOURCE = "op-pm-pv-layout";
const FRAME_URL = "/pv-layout-frame.html";
const MAX_DOWNLOAD_BYTES = 80 * 1024 * 1024;
const FULL_KEY = "op_pm_pv_layout_full_v1";

function readFullPreference(): boolean {
  try {
    return window.localStorage.getItem(FULL_KEY) === "1";
  } catch {
    return false;
  }
}

function writeFullPreference(full: boolean): void {
  try {
    window.localStorage.setItem(FULL_KEY, full ? "1" : "0");
  } catch {
    // Sem armazenamento: o modo só não fica lembrado.
  }
}

type Loaded = { tool: PvLayoutTool; layout: ProjectPvLayout };

function isRecord(value: unknown): value is PvLayoutRecord {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return typeof rec.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(rec.id);
}

function isStorage(value: unknown): value is Record<string, string> {
  return (
    !!value &&
    typeof value === "object" &&
    Object.entries(value as Record<string, unknown>).every(([k, v]) => k.startsWith("solcor-fv-") && typeof v === "string")
  );
}

/** Nome de ficheiro seguro (sem caminhos nem caracteres de controlo). */
export function safeFilename(name: unknown): string {
  const raw = typeof name === "string" ? name : "";
  // eslint-disable-next-line no-control-regex
  const clean = raw.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").replace(/^\.+/, "").trim().slice(0, 120);
  return clean || "layout-fv";
}

function downloadFromFrame(filename: unknown, data: unknown): void {
  let blob: Blob;
  if (data instanceof Blob) blob = data;
  else if (typeof data === "string") blob = new Blob([data], { type: "text/plain;charset=utf-8" });
  else if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) blob = new Blob([data as BlobPart]);
  else return;
  if (blob.size > MAX_DOWNLOAD_BYTES) return;
  // Força um tipo neutro: o ficheiro só é descarregado, nunca aberto aqui.
  const safe = new Blob([blob], { type: "application/octet-stream" });
  const url = URL.createObjectURL(safe);
  const a = document.createElement("a");
  a.href = url;
  a.download = safeFilename(filename);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function statusText(status: SaveStatus, canEdit: boolean): string {
  if (!canEdit) return "Só leitura: as alterações não ficam guardadas";
  switch (status.kind) {
    case "saving":
      return "A guardar na obra…";
    case "saved":
      return `Guardado na obra às ${status.at.toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" })}`;
    case "error":
      return `Não foi possível guardar: ${status.message}`;
    default:
      return "Guarda automaticamente na obra";
  }
}

export default function PvLayoutWorkspace() {
  const { projectId = "" } = useParams();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [frameError, setFrameError] = useState<string | null>(null);
  const [status, setStatus] = useState<SaveStatus>({ kind: "idle" });
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const saverRef = useRef<PvLayoutSaver | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);
  // Ecrã inteiro: a ferramenta cobre a janela toda (sem menu nem barra de topo) e,
  // quando o browser deixa, passa também a ecrã inteiro do sistema.
  const [full, setFull] = useState<boolean>(readFullPreference);

  const toggleFull = useCallback(() => {
    setFull((current) => {
      const next = !current;
      writeFullPreference(next);
      if (next) {
        const el = pageRef.current;
        if (el?.requestFullscreen && !document.fullscreenElement) void el.requestFullscreen().catch(() => undefined);
      } else if (document.fullscreenElement && document.exitFullscreen) {
        void document.exitFullscreen().catch(() => undefined);
      }
      return next;
    });
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("pv-layout-full", full);
    return () => document.documentElement.classList.remove("pv-layout-full");
  }, [full]);

  useEffect(() => {
    // Sair do ecrã inteiro do sistema (Esc) também sai do modo da página.
    const onChange = () => {
      if (!document.fullscreenElement && pageRef.current && full) {
        setFull(false);
        writeFullPreference(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && full) {
        setFull(false);
        writeFullPreference(false);
      }
    };
    document.addEventListener("fullscreenchange", onChange);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      window.removeEventListener("keydown", onKey);
    };
  }, [full]);

  const load = useCallback(() => {
    setError(null);
    setLoaded(null);
    Promise.all([getPvLayoutTool(), getProjectPvLayout(projectId)])
      .then(([tool, layout]) => setLoaded({ tool, layout }))
      .catch((err) => setError(errorMessage(err)));
  }, [projectId]);

  useEffect(load, [load]);

  useEffect(() => {
    if (!loaded) return undefined;
    const { tool, layout } = loaded;
    const saver = layout.can_edit ? new PvLayoutSaver(layout.project_id, layout.records, setStatus) : null;
    saverRef.current = saver;

    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const msg = event.data as Record<string, unknown> | null;
      if (!msg || msg.source !== SOURCE) return;
      switch (msg.type) {
        case "ready":
          frame.contentWindow?.postMessage(
            { source: SOURCE, type: "init", html: tool.html, storage: layout.storage, records: layout.records, readOnly: !layout.can_edit },
            "*"
          );
          break;
        case "storage":
          if (saver && isStorage(msg.storage)) saver.setStorage(msg.storage);
          break;
        case "record-put":
          if (saver && isRecord(msg.record)) saver.putRecord(msg.record);
          break;
        case "record-delete":
          if (saver && typeof msg.id === "string") saver.deleteRecord(msg.id);
          break;
        case "download":
          downloadFromFrame(msg.filename, msg.data);
          break;
        case "fatal":
          setFrameError(typeof msg.message === "string" ? msg.message : "Erro ao abrir a ferramenta.");
          break;
        default:
          break;
      }
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (saver?.hasPending()) {
        void saver.flush();
        event.preventDefault();
      }
    };
    window.addEventListener("message", onMessage);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("beforeunload", onBeforeUnload);
      if (saver) {
        void saver.flush().finally(() => saver.dispose());
      }
      saverRef.current = null;
    };
  }, [loaded]);

  const backTo = `/projects/${projectId}?tab=layout`;

  if (error) {
    return (
      <div className="pv-layout-page">
        <Link to={backTo} className="back-link">
          <Icon name="arrowLeft" size={16} /> Voltar à obra
        </Link>
        <ErrorState message={error} onRetry={load} />
      </div>
    );
  }
  if (!loaded) {
    return (
      <div className="pv-layout-page">
        <LoadingState label="A abrir o Layout FV…" />
      </div>
    );
  }

  const { layout } = loaded;
  return (
    <div ref={pageRef} className={`pv-layout-page pv-layout-page--workspace${full ? " pv-layout-page--full" : ""}`}>
      <div className="pv-layout-bar">
        <Link to={backTo} className="back-link pv-layout-bar__back">
          <Icon name="arrowLeft" size={16} /> {layout.project_name}
        </Link>
        <span
          className={`pv-layout-bar__status pv-layout-bar__status--${layout.can_edit ? status.kind : "readonly"}`}
          role="status"
        >
          {statusText(status, layout.can_edit)}
        </span>
        {layout.address && <span className="pv-layout-bar__address">Morada: {layout.address}</span>}
        <button type="button" className="btn pv-layout-bar__full" onClick={toggleFull} aria-pressed={full}>
          <Icon name={full ? "minimize" : "maximize"} size={16} /> {full ? "Sair do ecrã inteiro" : "Ecrã inteiro"}
        </button>
      </div>
      {frameError && (
        <Alert tone="danger" title="A ferramenta não arrancou">
          {frameError}
        </Alert>
      )}
      <iframe
        ref={frameRef}
        className="pv-layout-frame"
        title={`Layout FV — ${layout.project_name}`}
        src={FRAME_URL}
        sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
        allow="fullscreen"
        referrerPolicy="no-referrer"
      />
    </div>
  );
}
