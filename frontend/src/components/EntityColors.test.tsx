import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PmPicker } from "../pages/ProjectsClickupControls";
import { makeMe, makeProject } from "../test/fixtures";
import { renderWithProviders } from "../test/render";
import { clearEntityColors, EntityColor, findEntityColor, loadEntityColors } from "../theme/entityColors";
import { EntityColorButton, EntityColorsManager } from "./EntityColors";
import EntityTag, { MetaLine } from "./EntityTag";
import { Avatar } from "./ui";

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn(), apiDelete: vi.fn() }));
vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, ...api };
});

const PEOPLE = ["A", "B"].map((letter) => ({ id: `p-${letter}`, display_name: `PM ${letter}`, email: null, is_active: true }));
const ProjectSyntheticPicker = () => (
  <PmPicker project={makeProject({ editable_fields: ["pm_person_id"], pm_person_id: "p-A", pm_display_name: "PM A" })} people={PEOPLE} onChanged={() => undefined} />
);

const MANAGER = makeMe({ permissions: ["entity_color.manage"] });
const row = (overrides: Partial<EntityColor> = {}): EntityColor => ({
  kind: "person",
  id: "p1",
  name: "PM Sintético",
  background: "#facc15",
  text: null,
  border: null,
  ...overrides,
});

async function load(...rows: EntityColor[]) {
  api.apiGet.mockResolvedValue(rows);
  await loadEntityColors();
}

describe("cores de PMs e instaladores", () => {
  beforeEach(() => {
    Object.values(api).forEach((fn) => fn.mockReset());
    clearEntityColors();
  });

  it("sem cor definida o aspeto é o original", () => {
    const { container } = renderWithProviders(
      <>
        <EntityTag kind="person" id="p1" name="PM Sintético" />
        <Avatar name="PM Sintético" personId="p1" />
      </>,
    );
    expect(container.querySelector(".entity-colored")).toBeNull();
    expect(container.querySelector(".avatar")).not.toHaveAttribute("style");
  });

  it("a mesma cor aparece na etiqueta e no avatar, com texto legível", async () => {
    await load(row());
    const { container } = renderWithProviders(
      <>
        <EntityTag kind="person" id="p1" name="PM Sintético" />
        <Avatar name="PM Sintético" personId="p1" />
        <Avatar name="PM Sintético" personId="p2" />
      </>,
    );
    const colored = [...container.querySelectorAll<HTMLElement>(".entity-colored")];
    expect(colored).toHaveLength(2);
    for (const element of colored) {
      expect(element.style.getPropertyValue("--entity-bg")).toBe("#facc15");
      expect(element.style.getPropertyValue("--entity-text")).toBe("#111614");
    }
  });

  it("pelo nome só quando não há dúvida, e nunca entre tipos", () => {
    const rows = [row(), row({ id: "p2" }), row({ kind: "installer", id: "i1", name: "Instalador Sintético" })];
    expect(findEntityColor(rows, "person", null, "PM Sintético")).toBeNull();
    expect(findEntityColor(rows.slice(1), "person", null, "PM Sintético")?.id).toBe("p2");
    expect(findEntityColor(rows, "person", "p9", "PM Sintético")).toBeNull();
    expect(findEntityColor(rows, "person", null, "Instalador Sintético")).toBeNull();
    expect(findEntityColor(rows, "installer", "i1")?.id).toBe("i1");
  });

  it("junta legendas saltando as partes vazias", () => {
    const { container } = renderWithProviders(<MetaLine parts={["Cliente", null, "", <EntityTag key="pm" kind="person" name="PM" />, "Obra"]} />);
    expect(container).toHaveTextContent("Cliente · PM · Obra");
  });

  it("o botão só existe para quem pode mudar as cores", () => {
    renderWithProviders(<EntityColorButton kind="person" id="p1" name="PM Sintético" />, { me: makeMe({ permissions: [] }) });
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("escolher por HEX, guardar e ver a cor nova em todo o lado", async () => {
    api.apiPut.mockImplementation(async (_path: string, body: object) => row(body as Partial<EntityColor>));
    renderWithProviders(
      <>
        <EntityColorButton kind="person" id="p1" name="PM Sintético" />
        <span data-testid="lista">
          <EntityTag kind="person" id="p1" name="PM Sintético" />
        </span>
      </>,
      { me: MANAGER },
    );
    fireEvent.click(screen.getByRole("button", { name: "Cores de PM Sintético" }));
    const dialog = within(screen.getByRole("dialog", { name: "Cores — PM Sintético" }));
    expect(dialog.getByRole("button", { name: "Guardar" })).toBeDisabled();
    fireEvent.change(dialog.getByLabelText("Fundo: código HEX"), { target: { value: "#1D4ED8" } });
    fireEvent.change(dialog.getByLabelText("Texto: código HEX"), { target: { value: "#1d4ed8" } });
    expect(dialog.getByRole("status")).toHaveTextContent("Pouco contraste");
    fireEvent.click(dialog.getByRole("button", { name: "Texto: repor" }));
    fireEvent.change(dialog.getByLabelText("Contorno: escolher cor"), { target: { value: "#000000" } });
    // Só muda na app depois de guardar.
    expect(screen.getByTestId("lista").querySelector(".entity-colored")).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(api.apiPut).toHaveBeenCalledWith("/api/entity-colors/person/p1", { background: "#1d4ed8", text: null, border: "#000000" });
    const tag = screen.getByTestId("lista").querySelector<HTMLElement>(".entity-colored");
    expect(tag?.style.getPropertyValue("--entity-bg")).toBe("#1d4ed8");
  });

  it("repor volta ao original no servidor; cancelar não muda nada", async () => {
    await load(row());
    api.apiDelete.mockResolvedValue(undefined);
    renderWithProviders(<EntityColorButton kind="person" id="p1" name="PM Sintético" />, { me: MANAGER });
    const open = () => {
      fireEvent.click(screen.getByRole("button", { name: "Cores de PM Sintético" }));
      return within(screen.getByRole("dialog"));
    };
    let dialog = open();
    fireEvent.click(dialog.getByRole("button", { name: "Repor cor original" }));
    fireEvent.click(dialog.getByRole("button", { name: "Cancelar" }));
    expect(api.apiDelete).not.toHaveBeenCalled();
    dialog = open();
    expect(dialog.getByLabelText("Fundo: código HEX")).toHaveValue("#facc15");
    fireEvent.click(dialog.getByRole("button", { name: "Repor cor original" }));
    fireEvent.click(dialog.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(api.apiDelete).toHaveBeenCalledWith("/api/entity-colors/person/p1"));
  });

  it("se o servidor recusar, a janela fica aberta com o erro", async () => {
    api.apiPut.mockRejectedValue(new Error("x"));
    renderWithProviders(<EntityColorButton kind="installer" id="i1" name="Instalador Sintético" />, { me: MANAGER });
    fireEvent.click(screen.getByRole("button", { name: "Cores de Instalador Sintético" }));
    fireEvent.click(screen.getByRole("button", { name: "Laranja" }));
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível guardar a cor.");
  });

  it("o gestor lista PMs e instaladores e deixa procurar", async () => {
    api.apiGet.mockResolvedValue([
      { kind: "person", id: "p1", name: "PM Sintético", is_active: true },
      { kind: "installer", id: "i1", name: "Instalador Sintético", is_active: false },
    ]);
    renderWithProviders(<EntityColorsManager onClose={() => undefined} />, { me: MANAGER });
    expect(await screen.findByRole("button", { name: "Editar cores de PM Sintético" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Procurar PM ou instalador"), { target: { value: "instal" } });
    expect(screen.queryByRole("button", { name: "Editar cores de PM Sintético" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Editar cores de Instalador Sintético" }));
    expect(screen.getByRole("dialog", { name: "Cores — Instalador Sintético" })).toBeInTheDocument();
  });

  it("no seletor de PM há um botão de cores por pessoa, só para quem pode", () => {
    const view = renderWithProviders(<ProjectSyntheticPicker />, { me: MANAGER });
    fireEvent.click(screen.getByRole("button", { name: /Alterar PM/ }));
    fireEvent.click(screen.getByRole("button", { name: "Cores de PM B" }));
    expect(screen.getByRole("dialog", { name: "Cores — PM B" })).toBeInTheDocument();
    view.unmount();
    renderWithProviders(<ProjectSyntheticPicker />, { me: makeMe({ permissions: [] }) });
    fireEvent.click(screen.getByRole("button", { name: /Alterar PM/ }));
    expect(screen.queryByRole("button", { name: /^Cores de/ })).not.toBeInTheDocument();
  });
});
