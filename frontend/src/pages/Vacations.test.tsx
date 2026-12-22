import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { COMERCIAL_ME, makeMe, makeSummary } from "../test/fixtures";
import { renderWithProviders } from "../test/render";
import { todayIsoLisbon } from "../utils/dates";
import Vacations from "./Vacations";

const api = vi.hoisted(() => ({
  listAbsences: vi.fn(),
  getDashboardSummary: vi.fn(),
  listHolidays: vi.fn(),
  createHoliday: vi.fn(),
  updateHoliday: vi.fn(),
  deleteHoliday: vi.fn(),
  createAbsence: vi.fn(),
  listPeople: vi.fn(),
  listCollaboratorBirthdays: vi.fn(),
  listVacationBalances: vi.fn(),
  updateVacationBalance: vi.fn(),
  setPersonBirthDate: vi.fn(),
}));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, ...api };
});

function holiday(date: string) {
  return {
    id: "holiday-1",
    date,
    name: "Feriado de teste",
    scope: "municipal" as const,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.listAbsences.mockResolvedValue([]);
  api.createAbsence.mockResolvedValue({});
  api.listPeople.mockResolvedValue([
    { id: "person-target", display_name: "Pessoa Sintética", is_active: true },
  ]);
  api.getDashboardSummary.mockResolvedValue(
    makeSummary({
      upcoming_birthdays: [
        {
          person_id: "p-birthday",
          person_display_name: "Pessoa Aniversariante",
          birth_date: "1990-01-01",
          days_until: 0,
        },
      ],
    })
  );
  api.listHolidays.mockResolvedValue([holiday(todayIsoLisbon())]);
  const today = todayIsoLisbon();
  api.listCollaboratorBirthdays.mockResolvedValue([
    { person_id: "p-birthday", display_name: "Pessoa Aniversariante", month: Number(today.slice(5, 7)), day: Number(today.slice(8, 10)) },
  ]);
  api.listVacationBalances.mockResolvedValue([BALANCE]);
});

const BALANCE = {
  person_id: "p-balance",
  display_name: "Pessoa Saldo",
  year: Number(todayIsoLisbon().slice(0, 4)),
  entitled_days: 23,
  birthday_days: 1,
  carried_over_days: 2,
  carried_over_is_manual: false,
  used_days: 5,
  pending_days: 3,
  birthday_day_used: false,
  remaining_days: 20,
  note: "",
  birthday_month: 5,
  birthday_day: 14,
};

describe("Calendário de férias — feriados e aniversários", () => {
  it("marca feriados e aniversários na grelha e distingue visualmente o feriado", async () => {
    renderWithProviders(<Vacations />, { me: COMERCIAL_ME });

    const cell = await screen.findByRole("gridcell", {
      name: /Feriado de teste.*Aniversário de Pessoa Aniversariante/,
    });
    expect(within(cell).getByTitle("Feriado de teste")).toHaveClass("calendar__event--holiday");
    expect(within(cell).getByTitle("Aniversário: Pessoa Aniversariante")).toHaveClass("tone-warning");
    expect(screen.getByText("Feriado", { selector: ".legend span" })).toBeInTheDocument();
    expect(screen.getByText("🎂 Aniversário", { selector: ".legend span" })).toBeInTheDocument();
  });

  it("esconde a gestão no fluxo principal e permite gerir feriados no modal apenas com holiday.manage", async () => {
    const currentYear = Number(todayIsoLisbon().slice(0, 4));
    api.listHolidays.mockResolvedValue([
      holiday(todayIsoLisbon()),
      { ...holiday(`${currentYear - 1}-12-25`), id: "holiday-previous", name: "Feriado anterior" },
    ]);
    renderWithProviders(
      <Vacations />,
      { me: makeMe({ permissions: ["absence.view_all", "absence.manage_all", "absence.approve", "holiday.manage"] }) }
    );

    const openManagement = await screen.findByRole("button", { name: "Gerir feriados" });
    expect(screen.queryByRole("dialog", { name: "Gerir feriados" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Nome do feriado")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Desativar" })).not.toBeInTheDocument();
    const calendar = screen.getByRole("grid", { name: "Calendário de ausências" });
    expect(calendar.closest(".card")?.querySelector(".list__title")).toBeNull();
    await waitFor(() => expect(api.listHolidays).toHaveBeenCalledWith(undefined, undefined, true));

    openManagement.focus();
    fireEvent.click(openManagement);
    const management = await screen.findByRole("dialog", { name: "Gerir feriados" });
    expect(within(management).getByLabelText("Ano")).toHaveValue(String(currentYear));
    expect(within(management).getByText("Feriado de teste")).toBeInTheDocument();
    expect(within(management).queryByText("Feriado anterior")).not.toBeInTheDocument();
    fireEvent.change(within(management).getByLabelText("Ano"), { target: { value: String(currentYear - 1) } });
    expect(within(management).getByText("Feriado anterior")).toBeInTheDocument();
    expect(within(management).queryByText("Feriado de teste")).not.toBeInTheDocument();
    fireEvent.change(within(management).getByLabelText("Ano"), { target: { value: String(currentYear) } });
    expect(within(management).queryByLabelText("Nome do feriado")).not.toBeInTheDocument();

    fireEvent.click(within(management).getByRole("button", { name: "Adicionar feriado" }));
    fireEvent.change(within(management).getByLabelText("Nome do feriado"), { target: { value: "Feriado municipal" } });
    fireEvent.change(within(management).getByLabelText("Data do feriado"), { target: { value: "2026-06-13" } });
    fireEvent.change(within(management).getByLabelText("Âmbito"), { target: { value: "municipal" } });
    fireEvent.click(within(management).getByRole("button", { name: "Guardar feriado" }));

    await waitFor(() =>
      expect(api.createHoliday).toHaveBeenCalledWith({
        date: "2026-06-13",
        name: "Feriado municipal",
        scope: "municipal",
      })
    );
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Gerir feriados" })).not.toBeInTheDocument());
    expect(openManagement).toHaveFocus();
  });

  it("pede confirmação antes de desativar um feriado existente", async () => {
    renderWithProviders(
      <Vacations />,
      { me: makeMe({ permissions: ["absence.view_all", "absence.manage_all", "absence.approve", "holiday.manage"] }) }
    );
    fireEvent.click(await screen.findByRole("button", { name: "Gerir feriados" }));
    const management = await screen.findByRole("dialog", { name: "Gerir feriados" });
    fireEvent.click(within(management).getByRole("button", { name: "Desativar Feriado de teste" }));

    const confirmation = await screen.findByRole("dialog", { name: "Desativar feriado?" });
    expect(api.deleteHoliday).not.toHaveBeenCalled();
    fireEvent.click(within(confirmation).getByRole("button", { name: "Sim, desativar" }));
    await waitFor(() => expect(api.deleteHoliday).toHaveBeenCalledWith("holiday-1"));
  });

  it("não apresenta ação nem controlos de gestão sem holiday.manage", async () => {
    renderWithProviders(<Vacations />, { me: COMERCIAL_ME });
    expect(await screen.findByRole("grid", { name: "Calendário de ausências" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Gerir feriados" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Gerir feriados" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Nome do feriado")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Adicionar feriado" })).not.toBeInTheDocument();
  });
});

describe("Calendário de férias — erros do resumo", () => {
  it("mostra o erro (e não 'ninguém ausente') quando o resumo falha, e recarrega ao tentar de novo", async () => {
    api.getDashboardSummary.mockRejectedValueOnce(new ApiError(403, "Sem acesso ao resumo."));
    renderWithProviders(<Vacations />, { me: COMERCIAL_ME });

    expect(await screen.findAllByTestId("error-state")).toHaveLength(3);
    expect(screen.getAllByText("Sem acesso ao resumo.")).toHaveLength(3);
    expect(screen.queryByText("Ninguém ausente hoje.")).not.toBeInTheDocument();
    expect(screen.queryByText("Sem ausências marcadas.")).not.toBeInTheDocument();
    expect(screen.queryByText("Sem aniversários nos próximos 30 dias.")).not.toBeInTheDocument();

    api.getDashboardSummary.mockResolvedValueOnce(makeSummary());
    fireEvent.click(screen.getAllByRole("button", { name: "Tentar novamente" })[0]);

    expect(await screen.findByText("Ninguém ausente hoje.")).toBeInTheDocument();
    expect(screen.queryByTestId("error-state")).not.toBeInTheDocument();
    expect(api.getDashboardSummary).toHaveBeenCalledTimes(2);
  });

  it("mostra o saldo anual de cada pessoa e só o Chefe o pode ajustar", async () => {
    const { unmount } = renderWithProviders(<Vacations />, { me: COMERCIAL_ME });
    const row = (await screen.findByText("Pessoa Saldo")).closest("tr") as HTMLElement;
    expect(within(row).getByText("20 dias")).toBeInTheDocument();
    expect(within(row).getByText("14/05")).toBeInTheDocument();
    expect(within(row).getByText("3")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ajustar férias de Pessoa Saldo" })).not.toBeInTheDocument();
    unmount();

    api.updateVacationBalance.mockResolvedValue(BALANCE);
    renderWithProviders(<Vacations />, {
      me: makeMe({ permissions: ["absence.view_all", "absence.manage_all", "absence.approve"] }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Ajustar férias de Pessoa Saldo" }));
    fireEvent.change(screen.getByLabelText("Dias transitados do ano anterior"), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(api.updateVacationBalance).toHaveBeenCalledWith("p-balance", BALANCE.year, {
        entitled_days: 23,
        carried_over_days: 4,
        note: "",
      }),
    );
    expect(api.setPersonBirthDate).not.toHaveBeenCalled();
  });
});

describe("Registo de férias", () => {
  const manager = makeMe({ permissions: ["absence.view_all", "absence.manage_all"] });

  it("mostra dias úteis com feriado excluído e regista o intervalo para outra pessoa", async () => {
    api.listHolidays.mockImplementation((from?: string) =>
      Promise.resolve(from === "2031-06-09" ? [holiday("2031-06-10")] : []),
    );
    renderWithProviders(<Vacations />, { me: manager });
    fireEvent.click(await screen.findByRole("button", { name: /registar ausência/i }));
    await screen.findByRole("option", { name: "Pessoa Sintética" });
    fireEvent.change(await screen.findByLabelText("Pessoa"), { target: { value: "person-target" } });
    fireEvent.change(screen.getByLabelText(/^Início/), { target: { value: "2031-06-09" } });
    fireEvent.change(screen.getByLabelText(/^Fim/), { target: { value: "2031-06-22" } });

    expect(await screen.findByText("9 dias úteis")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Registar" }));
    await waitFor(() => expect(api.createAbsence).toHaveBeenCalledWith({
      person_id: "person-target",
      start_date: "2031-06-09",
      end_date: "2031-06-22",
      type: "ferias",
      note: "",
    }));
  });

  it("permite enviar um único dia a outra pessoa e mostra o erro da API", async () => {
    api.createAbsence.mockRejectedValue(new ApiError(400, "Não foi possível registar este dia."));
    renderWithProviders(<Vacations />, { me: manager });
    fireEvent.click(await screen.findByRole("button", { name: /registar ausência/i }));
    await screen.findByRole("option", { name: "Pessoa Sintética" });
    fireEvent.change(await screen.findByLabelText("Pessoa"), { target: { value: "person-target" } });
    fireEvent.change(screen.getByLabelText(/^Início/), { target: { value: "2031-06-09" } });
    fireEvent.click(screen.getByRole("button", { name: "Registar" }));

    await waitFor(() => expect(api.createAbsence).toHaveBeenCalledWith({
      person_id: "person-target",
      start_date: "2031-06-09",
      end_date: "2031-06-09",
      type: "ferias",
      note: "",
    }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível registar este dia.");
  });
});
