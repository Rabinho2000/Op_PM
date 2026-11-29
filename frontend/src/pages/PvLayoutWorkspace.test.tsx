import { act, screen, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../test/render";

const api = vi.hoisted(() => ({
  getPvLayoutTool: vi.fn(),
  getProjectPvLayout: vi.fn(),
  putPvLayoutStorage: vi.fn(),
  putPvLayoutRecord: vi.fn(),
  deletePvLayoutRecord: vi.fn(),
}));
vi.mock("../features/pvLayout/api", async () => {
  const actual = await vi.importActual<typeof import("../features/pvLayout/api")>("../features/pvLayout/api");
  return { ...actual, ...api };
});

import PvLayoutWorkspace, { safeFilename } from "./PvLayoutWorkspace";

const LAYOUT = {
  project_id: "obra-1",
  project_name: "Obra Sintética",
  address: "Rua Fictícia 1",
  can_edit: true,
  storage: { "solcor-fv-lang": "pt" },
  records: [],
};

function renderPage() {
  return renderWithProviders(
    <Routes>
      <Route path="/projects/:projectId/layout-fv" element={<PvLayoutWorkspace />} />
    </Routes>,
    { route: "/projects/obra-1/layout-fv" }
  );
}

function fromFrame(frame: HTMLIFrameElement, data: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: { source: "op-pm-pv-layout", ...data }, source: frame.contentWindow }));
  });
}

describe("Layout FV de uma obra", () => {
  beforeEach(() => {
    Object.values(api).forEach((fn) => fn.mockReset().mockResolvedValue(undefined));
    api.getPvLayoutTool.mockResolvedValue({ version: "pv-layout@abc", sha256: "x", html: "<p>ferramenta</p>" });
    api.getProjectPvLayout.mockResolvedValue(LAYOUT);
  });

  it("abre a ferramenta isolada, envia os dados da obra e grava o que ela muda", async () => {
    renderPage();
    const frame = (await screen.findByTitle("Layout FV — Obra Sintética")) as HTMLIFrameElement;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-popups allow-popups-to-escape-sandbox");
    expect(frame.getAttribute("sandbox")).not.toContain("allow-same-origin");
    const post = vi.spyOn(frame.contentWindow as Window, "postMessage");

    fromFrame(frame, { type: "ready" });
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ type: "init", html: "<p>ferramenta</p>", storage: LAYOUT.storage, readOnly: false }),
      "*"
    );

    fromFrame(frame, { type: "record-put", record: { id: "p1", name: "A", updated: 1, state: "{}", img: null, thumb: null, mods: 4, kwp: 2 } });
    fromFrame(frame, { type: "storage", storage: { "outra-chave": "ignorada" } });
    await waitFor(() => expect(api.putPvLayoutRecord).toHaveBeenCalledTimes(1), { timeout: 8000 });
    expect(api.putPvLayoutStorage).not.toHaveBeenCalled();
    expect(await screen.findByText(/Guardado na obra às/, undefined, { timeout: 3000 })).toBeInTheDocument();
  });

  it("ignora mensagens que não vêm do iframe", async () => {
    renderPage();
    await screen.findByTitle("Layout FV — Obra Sintética");
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { source: "op-pm-pv-layout", type: "record-put", record: { id: "x" } } }));
    });
    await new Promise((r) => setTimeout(r, 1700));
    expect(api.putPvLayoutRecord).not.toHaveBeenCalled();
  });

  it("quem não pode editar a obra vê em modo só leitura e nada é gravado", async () => {
    api.getProjectPvLayout.mockResolvedValue({ ...LAYOUT, can_edit: false });
    renderPage();
    const frame = (await screen.findByTitle("Layout FV — Obra Sintética")) as HTMLIFrameElement;
    expect(screen.getByText("Só leitura: as alterações não ficam guardadas")).toBeInTheDocument();
    fromFrame(frame, { type: "record-put", record: { id: "p1" } });
    await new Promise((r) => setTimeout(r, 1700));
    expect(api.putPvLayoutRecord).not.toHaveBeenCalled();
  });

  it("mostra o erro quando a ferramenta não está instalada", async () => {
    const { ApiError } = await import("../api/client");
    api.getPvLayoutTool.mockRejectedValue(new ApiError(503, "A ferramenta Layout FV não está instalada neste servidor."));
    renderPage();
    expect(await screen.findByText("A ferramenta Layout FV não está instalada neste servidor.")).toBeInTheDocument();
  });

  it("nomes de ficheiro descarregados não levam caminhos", () => {
    expect(safeFilename("../../etc/passwd")).toBe("_.._etc_passwd");
    expect(safeFilename("Layout Obra.pdf")).toBe("Layout Obra.pdf");
    expect(safeFilename(undefined)).toBe("layout-fv");
  });
});

describe("Layout FV em ecrã inteiro", () => {
  beforeEach(() => {
    localStorage.clear();
    Object.values(api).forEach((fn) => fn.mockReset().mockResolvedValue(undefined));
    api.getPvLayoutTool.mockResolvedValue({ version: "pv-layout@abc", sha256: "x", html: "<p>ferramenta</p>" });
    api.getProjectPvLayout.mockResolvedValue(LAYOUT);
  });

  it("o botão põe a ferramenta a ocupar o ecrã todo, lembra a escolha e sai com Esc", async () => {
    const { fireEvent } = await import("@testing-library/react");
    const first = renderPage();
    const frame = await screen.findByTitle("Layout FV — Obra Sintética");
    expect(frame).toHaveAttribute("allow", "fullscreen");
    fireEvent.click(screen.getByRole("button", { name: "Ecrã inteiro" }));
    expect(frame.closest(".pv-layout-page")).toHaveClass("pv-layout-page--full");
    expect(screen.getByRole("button", { name: "Sair do ecrã inteiro" })).toHaveAttribute("aria-pressed", "true");
    first.unmount();

    renderPage();
    const again = await screen.findByTitle("Layout FV — Obra Sintética");
    expect(again.closest(".pv-layout-page")).toHaveClass("pv-layout-page--full");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(again.closest(".pv-layout-page")).not.toHaveClass("pv-layout-page--full");
    expect(screen.getByRole("button", { name: "Ecrã inteiro" })).toBeInTheDocument();
  });
});
