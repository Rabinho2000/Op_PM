import { apiGet, apiPost } from "../../api/client";

export interface AssistantStatus {
  enabled: boolean;
  model: string;
  /** "desligado" | "sem_chave" | null */
  reason: string | null;
}

export interface AssistantChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AssistantChatResponse {
  reply: string;
  tools: { name: string; label: string }[];
  stop_reason: string | null;
}

export const getAssistantStatus = () => apiGet<AssistantStatus>("/api/assistant/status");

export const sendAssistantChat = (messages: AssistantChatMessage[], projectId?: string | null) =>
  apiPost<AssistantChatResponse>("/api/assistant/chat", { messages, project_id: projectId ?? null });
