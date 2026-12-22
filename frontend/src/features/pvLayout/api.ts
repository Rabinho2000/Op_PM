import { apiDelete, apiGet, apiPut } from "../../api/client";

/** Um layout da biblioteca da ferramenta (o registo que ela guardava no IndexedDB). */
export interface PvLayoutRecord {
  id: string;
  name: string;
  updated: number;
  state: string;
  img: string | null;
  thumb: string | null;
  mods: number;
  kwp: number;
  [extra: string]: unknown;
}

export interface ProjectPvLayout {
  project_id: string;
  project_name: string;
  address: string | null;
  can_edit: boolean;
  storage: Record<string, string>;
  records: PvLayoutRecord[];
}

export interface PvLayoutTool {
  version: string;
  sha256: string;
  html: string;
}

export interface PvLayoutProjectSummary {
  project_id: string;
  project_name: string;
  client_name: string | null;
  layouts: number;
  modules: number;
  kwp: number;
  updated_at: string | null;
  thumb: string | null;
  latest_name: string;
}

let toolPromise: Promise<PvLayoutTool> | null = null;

/** O HTML da ferramenta (privado, ~4 MB): pedido uma vez por sessão da página. */
export function getPvLayoutTool(): Promise<PvLayoutTool> {
  if (!toolPromise) {
    toolPromise = apiGet<PvLayoutTool>("/api/pv-layout-tool").catch((err) => {
      toolPromise = null;
      throw err;
    });
  }
  return toolPromise;
}

export const getProjectPvLayout = (projectId: string) =>
  apiGet<ProjectPvLayout>(`/api/projects/${projectId}/pv-layout`);

export const putPvLayoutStorage = (projectId: string, storage: Record<string, string>) =>
  apiPut<void>(`/api/projects/${projectId}/pv-layout/storage`, { storage });

export const putPvLayoutRecord = (projectId: string, record: PvLayoutRecord, keepImage: boolean) =>
  apiPut<{ id: string; name: string }>(
    `/api/projects/${projectId}/pv-layout/records/${encodeURIComponent(record.id)}`,
    { record: keepImage ? { ...record, img: null } : record, keep_image: keepImage }
  );

export const deletePvLayoutRecord = (projectId: string, recordId: string) =>
  apiDelete<void>(`/api/projects/${projectId}/pv-layout/records/${encodeURIComponent(recordId)}`);

export const listPvLayoutProjects = () => apiGet<PvLayoutProjectSummary[]>("/api/pv-layouts");
