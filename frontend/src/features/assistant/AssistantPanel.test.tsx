import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../../test/render";

const api = vi.hoisted(() => ({ getAssistantStatus: vi.fn(), sendAssistantChat: vi.fn() }));
vi.mock("./api", async () => {
  const actual = await vi.importActual<typeof import("./api")>("./api");
  return { ...actual, ...api };
});

import { ApiError } from "../../api/client";
import AssistantPanel from "./AssistantPanel";
import { AssistantMarkdown } from "./markdown";
import { clearAssistantEntries } from "./store";

describe("Assistente", () => {
  beforeEach(() => {
    clearAssistantEntries();
    sessionStorage.clear();
    api.getAssistantStatus.mockReset().mockResolvedValue({ enabled: true, model: "claude-opus-5-5", reason: null });
    api.sendAssistantChat.mockReset();
  });

  it("envia a pergunta com a conversa e a obra aberta e mostra a resposta", async () => {
    api.sendAssistantChat.mockResolvedValue({
      reply: "Tem **2 obras** em construção:\n- Obra A\n- Obra B",
      tools: [{ name: "procurar_obras", label: "Procurou obras" }],
      stop_reason: "end_turn",
    });
    renderWithProviders(<AssistantPanel projectId="obra-1" onClose={() => undefined} />);
    const input = await screen.findByLabelText("Pergunta ao assistente");
    await waitFor(() => expect(input).not.toBeDisabled());
    fireEvent.change(input, { target: { value: "Que obras estão em construção?" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByText("2 obras")).toBeInTheDocument();
    expect(screen.getByText("Obra B").tagName).toBe("LI");
    expect(screen.getByText("Procurou obras")).toBeInTheDocument();
    expect(api.sendAssistantChat).toHaveBeenCalledWith([{ role: "user", content: "Que obras estão em construção?" }], "obra-1");
  });

  it("avisa quando não está ligado e não deixa escrever", async () => {
    api.getAssistantStatus.mockResolvedValue({ enabled: false, model: "claude-opus-5-5", reason: "desligado" });
    renderWithProviders(<AssistantPanel projectId={null} onClose={() => undefined} />);
    expect(await screen.findByText(/ainda não está ligado neste servidor/)).toBeInTheDocument();
    expect(screen.getByLabelText("Pergunta ao assistente")).toBeDisabled();
  });

  it("mostra o erro do servidor e não o manda de volta na conversa seguinte", async () => {
    api.sendAssistantChat
      .mockRejectedValueOnce(new ApiError(429, "Chegou ao limite de 40 perguntas por hora."))
      .mockResolvedValueOnce({ reply: "Ok.", tools: [], stop_reason: "end_turn" });
    renderWithProviders(<AssistantPanel projectId={null} onClose={() => undefined} />);
    const input = await screen.findByLabelText("Pergunta ao assistente");
    await waitFor(() => expect(input).not.toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: "Que tarefas tenho em atraso?" }));
    expect(await screen.findByText("Chegou ao limite de 40 perguntas por hora.")).toBeInTheDocument();
    await waitFor(() => expect(input).not.toBeDisabled());
    fireEvent.change(input, { target: { value: "E agora?" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    await screen.findByText("Ok.");
    expect(api.sendAssistantChat).toHaveBeenLastCalledWith(
      [
        { role: "user", content: "Que tarefas tenho em atraso?" },
        { role: "user", content: "E agora?" },
      ],
      null
    );
  });

  it("o markdown da resposta nunca vira HTML", () => {
    const { container } = renderWithProviders(<AssistantMarkdown text={'<img src=x onerror="alert(1)"> **ok**'} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(screen.getByText("ok").tagName).toBe("STRONG");
  });
});
