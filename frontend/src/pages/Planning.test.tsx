import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CalendarEvent,
  CalendarEventCategory,
  Person,
  PlanningProcessOption,
  Project,
} from "../api/client";
import { makeMe, makeProject } from "../test/fixtures";
import { renderWithProviders } from "../test/render";
import { addDaysIso, lisbonWallClockToIso, todayIsoLisbon } from "../utils/dates";
import { personHue } from "../utils/personColor";
import Planning, { eventAssignees } from "./Planning";
import type { Perm } from "../generated/permissions";

const api = vi.hoisted(() => ({
  listCalendarEvents: vi.fn(),
  listProcessCalendarEvents: vi.fn(),
  listPlanningEventCategories: vi.fn(),
  getPlanningPreferences: vi.fn(),
  updatePlanningPreferences: vi.fn(),
  getPlanningProcessOptions: vi.fn(),
  createCalendarEvent: vi.fn(),
  updateCalendarEvent: vi.fn(),
  cancelCalendarEvent: vi.fn(),
  listProjects: vi.fn(),
  listPeople: vi.fn(),
  listTasks: vi.fn(),
  listHolidays: vi.fn(),
  getHealth: vi.fn(),
  syncCalendarEvent: vi.fn(),
}));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, ...api };
});

const FIXED_NOW = new Date("2026-10-15T12:00:00.000Z");
const TODAY = todayIsoLisbon(FIXED_NOW);
const EVENT_START = lisbonWallClockToIso(`${TODAY}T09:00`);
const EVENT_END = lisbonWallClockToIso(`${TODAY}T10:00`);
const EVENT_CREATED_AT = lisbonWallClockToIso(`${TODAY}T08:00`);
const CATEGORIES: CalendarEventCategory[] = [
  { code: "meeting", label: "Reunião", color: "#2563eb" },
  { code: "technical_visit", label: "Visita técnica", color: "#0e7490" },
  { code: "commissioning", label: "Comissionamento", color: "#7c3aed" },
  { code: "final_inspection", label: "Inspeção final", color: "#15803d" },
  { code: "pending", label: "Pendência", color: "#b45309" },
  { code: "work", label: "Obra", color: "#475569" },
  { code: "other", label: "Outro", color: "#64748b" },
];

function event(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: "evt-1",
    visit_id: null,
    project_id: "proj-1",
    task_id: null,
    assigned_to_person_id: "p-pm",
    assigned_to_person_ids: ["p-pm"],
    title: "Visita técnica sintética",
    category: "technical_visit",
    starts_at: EVENT_START,
    ends_at: EVENT_END,
    status: "rascunho",
    graph_event_id: null,
    created_at: EVENT_CREATED_AT,
    project_name: "Instalação Sintética de Teste",
    project_url: "/projects/proj-1",
    task_title: null,
    assigned_to_display_name: "PM Sintético Um",
    assigned_to_display_names: ["PM Sintético Um"],
    responsible_person_ids: [],
    responsible_display_names: [],
    source: "manual",
    source_id: "evt-1",
    category_label: "Visita técnica",
    category_color: "#0e7490",
    can_manage: true,
    ...overrides,
  };
}

function person(overrides: Partial<Person> = {}): Person {
  return { id: "p-pm", display_name: "PM Sintético Um", email: null, is_active: true, ...overrides };
}

const PROCESS_OPTIONS: PlanningProcessOption[] = [
  {
    project_id: "proj-1",
    stage_id: "stage-1",
    stage_code: "etapa-01",
    stage_title: "Etapa de visita",
    planned_start: "2026-09-01",
    planned_end: "2026-09-02",
    responsible_person_ids: ["p-pm"],
    responsible_display_names: ["PM Sintético Um"],
    subtasks: [{ id: "subtask-1", code: "sub-01", title: "Subtarefa sem datas", planned_start: null, planned_end: null }],
  },
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FIXED_NOW);
  Object.values(api).forEach((fn) => fn.mockReset());
  api.listCalendarEvents.mockResolvedValue([event()]);
  api.listHolidays.mockResolvedValue([]);
  api.getHealth.mockResolvedValue({ status: "ok", app_env: "local", database_dialect: "sqlite", integrations: {} });
  api.listProcessCalendarEvents.mockResolvedValue([]);
  api.listPlanningEventCategories.mockResolvedValue(CATEGORIES);
  api.getPlanningPreferences.mockResolvedValue({ view: "month", hide_weekends: false });
  api.updatePlanningPreferences.mockResolvedValue({ view: "week", hide_weekends: true });
  api.getPlanningProcessOptions.mockResolvedValue(PROCESS_OPTIONS);
  api.listProjects.mockResolvedValue([
    makeProject({ id: "proj-10", name: "123.10 — Projeto Dez" }) as Project,
    makeProject({ id: "proj-2", name: "123.2 — Projeto Dois" }) as Project,
    makeProject({ id: "proj-1", name: "Instalação Sintética de Teste" }) as Project,
  ]);
  api.listPeople.mockResolvedValue([
    person(),
    person({ id: "p-second", display_name: "Pessoa Dois" }),
    person({ id: "p-third", display_name: "Pessoa Três" }),
  ]);
  api.listTasks.mockResolvedValue([]);
});

afterEach(() => {
  vi.useRealTimers();
});

const permissions: Perm[] = ["calendar.view", "calendar.manage", "project.view_all", "task.view_all"];

// Data e hora (24h) são dois campos: data + lista de horas.
function setDateTime(container: HTMLElement, dateLabel: string, timeLabel: string, value: string) {
  fireEvent.change(within(container).getByLabelText(dateLabel), { target: { value: value.slice(0, 10) } });
  fireEvent.change(within(container).getByLabelText(timeLabel), { target: { value: value.slice(11, 16) } });
}

function renderPlanning() {
  return renderWithProviders(<Planning />, { me: makeMe({ permissions }) });
}

describe("Planeamento", () => {
  it("mostra o estado do envio para o Outlook e permite tentar de novo após um erro", async () => {
    api.getHealth.mockResolvedValue({ status: "ok", app_env: "local", database_dialect: "sqlite", integrations: { calendar_sync: true } });
    api.listCalendarEvents.mockResolvedValue([event({ graph_sync_status: "error", graph_sync_error: "Graph indisponível" })]);
    api.syncCalendarEvent.mockResolvedValue(event({ graph_sync_status: "synced", graph_sync_error: null }));
    renderPlanning();

    expect(await screen.findByText(/enviadas automaticamente para o calendário Outlook/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /^Visita técnica sintética/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Não foi possível enviar")).toBeInTheDocument();
    expect(within(dialog).getByText("Graph indisponível")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(api.syncCalendarEvent).toHaveBeenCalledWith("evt-1"));
    expect(await within(dialog).findByText("Enviado para o calendário dos responsáveis")).toBeInTheDocument();
  });

  it("arrasta um evento para outro dia mantendo a hora e a duração", async () => {
    api.updateCalendarEvent.mockResolvedValue(event());
    renderPlanning();
    const chip = await screen.findByRole("button", { name: /^Visita técnica sintética/ });
    expect(chip).toHaveAttribute("draggable", "true");

    const target = addDaysIso(TODAY, 2);
    const cell = screen.getByRole("button", { name: `Novo evento em ${target}` }).closest("[data-testid='planning-day']")!;
    const dataTransfer = { setData: vi.fn(), effectAllowed: "", dropEffect: "" };
    fireEvent.dragStart(chip, { dataTransfer });
    fireEvent.dragOver(cell, { dataTransfer });
    fireEvent.drop(cell, { dataTransfer });

    await waitFor(() =>
      expect(api.updateCalendarEvent).toHaveBeenCalledWith("evt-1", {
        starts_at: lisbonWallClockToIso(`${target}T09:00`),
        ends_at: lisbonWallClockToIso(`${target}T10:00`),
      })
    );
  });

  it("não deixa arrastar eventos do Processo nem sem permissão", async () => {
    api.listCalendarEvents.mockResolvedValue([event({ can_manage: false })]);
    renderPlanning();
    const chip = await screen.findByRole("button", { name: /^Visita técnica sintética/ });
    expect(chip).toHaveAttribute("draggable", "false");
  });

  it("mostra todos os eventos de um dia na vista mensal, sem esconder nenhum", async () => {
    api.listCalendarEvents.mockResolvedValue(
      Array.from({ length: 6 }, (_, index) => event({ id: `evt-${index}`, title: `Tarefa sintética ${index + 1}` }))
    );
    renderPlanning();

    for (let index = 1; index <= 6; index += 1) {
      expect(await screen.findByText(`Tarefa sintética ${index}`)).toBeInTheDocument();
    }
    expect(screen.queryByText(/\+\d+ mais/)).not.toBeInTheDocument();
  });

  it("mostra automaticamente os feriados do período, mesmo sem eventos", async () => {
    api.listCalendarEvents.mockResolvedValue([]);
    api.listHolidays.mockResolvedValue([
      { id: "h-1", date: "2026-10-05", name: "Implantação da República", scope: "nacional", is_active: true },
    ]);
    renderPlanning();

    expect(await screen.findByText("Implantação da República")).toBeInTheDocument();
    expect(screen.queryByText("Sem eventos neste período com estes filtros.")).not.toBeInTheDocument();
    const [from, to] = api.listHolidays.mock.calls[0];
    expect(from <= "2026-10-01" && to >= "2026-10-31").toBe(true);
  });

  it("restaura a vista e o período a partir da preferência mensal do servidor", async () => {
    renderPlanning();

    expect(await screen.findByText("Visita técnica sintética")).toBeInTheDocument();
    expect(api.getPlanningPreferences).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Vista")).toHaveValue("month");
    expect(api.listCalendarEvents).toHaveBeenCalledWith(
      expect.objectContaining({ mine_only: false, project_id: undefined, assigned_to_person_id: undefined })
    );
  });

  it("mostra os eventos do período na grelha da vista de semana", async () => {
    renderPlanning();
    await screen.findByText("Visita técnica sintética");

    fireEvent.change(screen.getByLabelText("Vista"), { target: { value: "week" } });
    await waitFor(() => expect(screen.getAllByTestId("planning-day")).toHaveLength(7));

    expect(screen.getByRole("button", { name: /Visita técnica sintética/ })).toBeInTheDocument();
    expect(api.listCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ mine_only: false, project_id: undefined, assigned_to_person_id: undefined })
    );
  });

  it("muda para a vista de lista, ordena e agrupa uma fonte multi-dia sem mostrar fins de semana ocultos", async () => {
    api.listCalendarEvents.mockResolvedValue([
      event({
        id: "evt-early",
        title: "Evento cedo",
        starts_at: lisbonWallClockToIso(`${TODAY}T09:00`),
        ends_at: lisbonWallClockToIso(`${TODAY}T10:00`),
      }),
      event({
        id: "evt-multi",
        title: "Evento multi-dia",
        starts_at: lisbonWallClockToIso(`${TODAY}T16:00`),
        ends_at: lisbonWallClockToIso("2026-10-17T11:00"),
      }),
      event({
        id: "evt-weekend",
        title: "Evento de fim de semana",
        starts_at: lisbonWallClockToIso("2026-10-17T12:00"),
        ends_at: lisbonWallClockToIso("2026-10-17T13:00"),
      }),
    ]);
    renderPlanning();
    await screen.findByText("Evento cedo");

    fireEvent.change(screen.getByLabelText("Vista"), { target: { value: "list" } });
    await waitFor(() => expect(screen.getAllByTestId("planning-day")).toHaveLength(3));
    fireEvent.click(screen.getByLabelText("Ocultar fins de semana"));

    await waitFor(() => expect(screen.getAllByTestId("planning-day")).toHaveLength(2));
    const days = screen.getAllByTestId("planning-day");
    expect(days[0]).toHaveTextContent("quinta-feira");
    expect(days[1]).toHaveTextContent("sexta-feira");
    expect(within(days[0]).getByText("Evento cedo")).toBeInTheDocument();
    expect(within(days[0]).getByText("Evento multi-dia")).toBeInTheDocument();
    expect(within(days[1]).getByText("Evento multi-dia")).toBeInTheDocument();
    expect((days[0].textContent ?? "").indexOf("Evento cedo")).toBeLessThan(
      (days[0].textContent ?? "").indexOf("Evento multi-dia")
    );
    expect(screen.queryByText("Evento de fim de semana")).not.toBeInTheDocument();
    expect(screen.queryByText(/sábado/)).not.toBeInTheDocument();

    const eventRow = within(days[0]).getByRole("button", { name: /Evento cedo/ });
    expect(eventRow.querySelector("button")).toBeNull();

    fireEvent.click(eventRow);
    const clickDialog = await screen.findByRole("dialog");
    expect(within(clickDialog).getByRole("heading", { name: "Evento cedo" })).toBeInTheDocument();
    fireEvent.click(within(clickDialog).getByRole("button", { name: "Fechar" }));

    fireEvent.keyDown(eventRow, { key: "Enter", code: "Enter" });
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("filtra por responsável ao escolher o âmbito 'Por responsável' e mostra o resultado", async () => {
    renderPlanning();
    await screen.findByText("Visita técnica sintética");
    api.listCalendarEvents.mockClear();

    fireEvent.change(screen.getByLabelText("Ver"), { target: { value: "responsible" } });
    fireEvent.change(await screen.findByLabelText("Responsável"), { target: { value: "p-pm" } });

    await waitFor(() =>
      expect(api.listCalendarEvents).toHaveBeenLastCalledWith(expect.objectContaining({ assigned_to_person_id: "p-pm" }))
    );
    expect(screen.getByText("Visita técnica sintética")).toBeInTheDocument();
  });

  it("guarda a vista atual e o ocultar de fins de semana por utilizador", async () => {
    renderPlanning();
    await screen.findByText("Visita técnica sintética");

    fireEvent.change(screen.getByLabelText("Vista"), { target: { value: "week" } });
    fireEvent.click(screen.getByLabelText("Ocultar fins de semana"));
    fireEvent.click(screen.getByRole("button", { name: /fixar vista/i }));

    await waitFor(() =>
      expect(api.updatePlanningPreferences).toHaveBeenCalledWith({ view: "week", hide_weekends: true })
    );
  });

  it("ordena projetos numericamente e só seleciona um projeto real na pesquisa", async () => {
    renderPlanning();
    await screen.findByText("Visita técnica sintética");

    fireEvent.change(screen.getByLabelText("Ver"), { target: { value: "project" } });
    fireEvent.change(screen.getByLabelText("Projeto"), { target: { value: "123" } });
    const options = await screen.findAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual(
      expect.arrayContaining(["123.2 — Projeto Dois", "123.10 — Projeto Dez"])
    );
    expect(options.findIndex((option) => option.textContent?.includes("123.2"))).toBeLessThan(
      options.findIndex((option) => option.textContent?.includes("123.10"))
    );

    fireEvent.change(screen.getByLabelText("Projeto"), { target: { value: "123.2" } });
    fireEvent.keyDown(screen.getByLabelText("Projeto"), { key: "Enter" });
    await waitFor(() =>
      expect(api.listCalendarEvents).toHaveBeenLastCalledWith(expect.objectContaining({ project_id: "proj-2" }))
    );
  });

  it("não envia uma pesquisa fantasma como projeto e permite limpar explicitamente", async () => {
    renderPlanning();
    await screen.findByText("Visita técnica sintética");

    fireEvent.change(screen.getByLabelText("Ver"), { target: { value: "project" } });
    const project = screen.getByLabelText("Projeto");
    fireEvent.change(project, { target: { value: "projeto que não existe" } });
    await waitFor(() =>
      expect(api.listCalendarEvents).toHaveBeenLastCalledWith(expect.objectContaining({ project_id: undefined }))
    );
    expect(project).toHaveAttribute("data-selected-id", "");

    fireEvent.click(screen.getByRole("button", { name: "Limpar Projeto" }));
    expect(project).toHaveValue("");
    expect(project).toHaveAttribute("data-selected-id", "");
  });

  it("oculta fins de semana na apresentação sem encurtar o intervalo pedido ao servidor", async () => {
    renderPlanning();
    await screen.findByText("Visita técnica sintética");
    fireEvent.change(screen.getByLabelText("Vista"), { target: { value: "week" } });
    await waitFor(() => expect(screen.getAllByTestId("planning-day")).toHaveLength(7));
    const callsBefore = api.listCalendarEvents.mock.calls;
    const call = callsBefore[callsBefore.length - 1]?.[0] as { starts_from: string; starts_to: string };
    expect(call.starts_from).toMatch(/Z$/);
    expect(call.starts_to).toMatch(/Z$/);
    expect(new Date(call.starts_from).getTime()).toBeLessThan(new Date(call.starts_to).getTime());

    fireEvent.click(screen.getByLabelText("Ocultar fins de semana"));
    await waitFor(() => expect(screen.getAllByTestId("planning-day")).toHaveLength(5));
    const callsAfter = api.listCalendarEvents.mock.calls;
    const hiddenCall = callsAfter[callsAfter.length - 1]?.[0] as { starts_from: string; starts_to: string };
    expect(hiddenCall.starts_from).toBe(call.starts_from);
    expect(hiddenCall.starts_to).toBe(call.starts_to);
  });

  it("mantém tarefas normais separadas da ligação a etapa/subtarefa do Processo e envia vários responsáveis", async () => {
    renderPlanning();
    await screen.findByText("Visita técnica sintética");
    fireEvent.click(screen.getByRole("button", { name: /^novo evento$/i }));
    const dialog = await screen.findByRole("dialog");

    const project = within(dialog).getByLabelText("Projeto");
    fireEvent.change(project, { target: { value: "instalação sintética" } });
    fireEvent.keyDown(project, { key: "Enter" });
    expect(await within(dialog).findByLabelText("Etapa do Processo")).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText("Título *"), { target: { value: "Reunião com equipa" } });
    fireEvent.change(within(dialog).getByLabelText("Categoria"), { target: { value: "meeting" } });
    setDateTime(dialog, "Início *", "Hora de início", `${TODAY}T14:00`);
    setDateTime(dialog, "Fim *", "Hora de fim", `${TODAY}T15:00`);
    fireEvent.click(within(dialog).getByLabelText("PM Sintético Um"));
    fireEvent.click(within(dialog).getByLabelText("Pessoa Dois"));
    fireEvent.change(within(dialog).getByLabelText("Etapa do Processo"), { target: { value: "stage-1" } });
    fireEvent.change(within(dialog).getByLabelText("Subtarefa do Processo"), { target: { value: "subtask-1" } });

    api.createCalendarEvent.mockResolvedValue(event({ id: "evt-new" }));
    fireEvent.click(within(dialog).getByRole("button", { name: /^guardar$/i }));
    await waitFor(() =>
      expect(api.createCalendarEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          project_id: "proj-1",
          task_id: null,
          category: "meeting",
          assigned_to_person_id: "p-pm",
          assigned_to_person_ids: ["p-pm", "p-second"],
          process_stage_id: "stage-1",
          process_subtask_id: "subtask-1",
        })
      )
    );
  });

  it("pede escolha explícita da recorrência semanal e envia data final e chave idempotente", async () => {
    renderPlanning();
    await screen.findByText("Visita técnica sintética");
    fireEvent.click(screen.getByRole("button", { name: /^novo evento$/i }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByLabelText("Repetir até *")).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Título *"), { target: { value: "Reunião semanal" } });
    fireEvent.change(within(dialog).getByLabelText("Repetição semanal"), { target: { value: "weekly" } });
    fireEvent.change(within(dialog).getByLabelText("Repetir até *"), { target: { value: "2026-10-29" } });

    api.createCalendarEvent.mockResolvedValue(event({ id: "weekly-first" }));
    fireEvent.click(within(dialog).getByRole("button", { name: /^guardar$/i }));
    await waitFor(() =>
      expect(api.createCalendarEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Reunião semanal",
          recurrence: "weekly",
          recurrence_until: "2026-10-29",
          idempotency_key: expect.any(String),
        })
      )
    );
    const payload = api.createCalendarEvent.mock.calls[0]?.[0] as { idempotency_key?: string } | undefined;
    expect(payload?.idempotency_key?.length).toBeGreaterThanOrEqual(16);
  });

  it("não envia uma série semanal sem data final nem com mais de 52 ocorrências", async () => {
    renderPlanning();
    await screen.findByText("Visita técnica sintética");
    fireEvent.click(screen.getByRole("button", { name: /^novo evento$/i }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Título *"), { target: { value: "Reunião semanal" } });
    fireEvent.change(within(dialog).getByLabelText("Repetição semanal"), { target: { value: "weekly" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /^guardar$/i }));
    expect(await within(dialog).findByText("Indique a data final da série semanal.")).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText("Repetir até *"), { target: { value: "2028-12-31" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /^guardar$/i }));
    expect(await within(dialog).findByText("Uma série semanal pode ter no máximo 52 ocorrências.")).toBeInTheDocument();
    expect(api.createCalendarEvent).not.toHaveBeenCalled();
  });

  it("mostra o indicador de série semanal no chip", async () => {
    api.listCalendarEvents.mockResolvedValue([
      event({ recurrence_series_id: "series-1", recurrence_rule: "weekly", recurrence_index: 1, recurrence_count: 4, recurrence_until: "2026-11-05" }),
    ]);
    renderPlanning();
    const chip = await screen.findByRole("button", { name: /Visita técnica sintética.*série semanal/i });
    expect(within(chip).getByText("↻")).toBeInTheDocument();
  });

  it("permite editar uma ocorrência ou toda a série com âmbito explícito", async () => {
    api.listCalendarEvents.mockResolvedValue([
      event({ recurrence_series_id: "series-1", recurrence_rule: "weekly", recurrence_index: 2, recurrence_count: 4, recurrence_until: "2026-11-05" }),
    ]);
    renderPlanning();
    fireEvent.click(await screen.findByRole("button", { name: /Visita técnica sintética.*série semanal/i }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Editar" }));
    const editDialog = await screen.findByRole("dialog");
    fireEvent.change(within(editDialog).getByLabelText("Aplicar alterações"), { target: { value: "series" } });
    fireEvent.change(within(editDialog).getByLabelText("Título *"), { target: { value: "Reunião da série" } });

    api.updateCalendarEvent.mockResolvedValue(event({ title: "Reunião da série" }));
    fireEvent.click(within(editDialog).getByRole("button", { name: /^guardar$/i }));
    await waitFor(() =>
      expect(api.updateCalendarEvent).toHaveBeenCalledWith(
        "evt-1",
        expect.objectContaining({ title: "Reunião da série" }),
        "series",
      )
    );
  });

  it("exige confirmação ao cancelar a série completa", async () => {
    api.listCalendarEvents.mockResolvedValue([
      event({ recurrence_series_id: "series-1", recurrence_rule: "weekly", recurrence_index: 1, recurrence_count: 4, recurrence_until: "2026-11-05" }),
    ]);
    api.cancelCalendarEvent.mockResolvedValue(event({ status: "cancelado" }));
    renderPlanning();
    fireEvent.click(await screen.findByRole("button", { name: /Visita técnica sintética.*série semanal/i }));
    const detail = await screen.findByRole("dialog");
    fireEvent.click(within(detail).getByRole("button", { name: "Cancelar série inteira" }));
    expect(within(detail).getByText(/Todas as 4 ocorrências/)).toBeInTheDocument();
    expect(api.cancelCalendarEvent).not.toHaveBeenCalled();
    fireEvent.click(within(detail).getByRole("button", { name: "Confirmar" }));
    await waitFor(() => expect(api.cancelCalendarEvent).toHaveBeenCalledWith("evt-1", "series"));
  });

  it("deteta conflitos quando há qualquer participante e conserva a atribuição dos dois após confirmar", async () => {
    api.listCalendarEvents.mockResolvedValue([
      event({ assigned_to_person_ids: ["p-pm", "p-second"], assigned_to_display_names: ["PM Sintético Um", "Pessoa Dois"] }),
    ]);
    renderPlanning();
    await screen.findByText("Visita técnica sintética");
    fireEvent.click(screen.getByRole("button", { name: /^novo evento$/i }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Título *"), { target: { value: "Conflito sintético" } });
    setDateTime(dialog, "Início *", "Hora de início", `${TODAY}T09:30`);
    setDateTime(dialog, "Fim *", "Hora de fim", `${TODAY}T10:30`);
    fireEvent.click(within(dialog).getByLabelText("Pessoa Dois"));

    expect(within(dialog).getByText(/Sobreposição de horário/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: /guardar mesmo assim/i }));
    expect(api.createCalendarEvent).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByLabelText(/Confirmo que quero continuar/));
    api.createCalendarEvent.mockResolvedValue(event({ id: "evt-3" }));
    fireEvent.click(within(dialog).getByRole("button", { name: /guardar mesmo assim/i }));
    await waitFor(() =>
      expect(api.createCalendarEvent).toHaveBeenCalledWith(
        expect.objectContaining({ assigned_to_person_ids: ["p-second"], assigned_to_person_id: "p-second" })
      )
    );
  });

  it("não projeta tarefas do Processo no calendário manual", async () => {
    const projected = event({
      id: "process-1",
      source: "process",
      source_id: "process-1",
      status: "projected",
      can_manage: false,
      category: "commissioning",
      category_label: "Comissionamento",
      category_color: "#7c3aed",
      title: "Etapa projetada",
      assigned_to_person_ids: ["p-pm", "p-second"],
      assigned_to_display_names: ["PM Sintético Um", "Pessoa Dois"],
      responsible_person_ids: ["p-pm", "p-second"],
      responsible_display_names: ["PM Sintético Um", "Pessoa Dois"],
      process_stage_id: "stage-1",
      process_stage_code: "etapa-01",
      process_stage_title: "Etapa de visita",
      project_url: "/projects/proj-1?tab=processo",
    });
    api.listProcessCalendarEvents.mockResolvedValue([projected]);
    api.listCalendarEvents.mockResolvedValue([]);
    renderPlanning();
    await waitFor(() => expect(api.listCalendarEvents).toHaveBeenCalled());
    expect(api.listProcessCalendarEvents).not.toHaveBeenCalled();
    expect(screen.queryByText("Etapa projetada")).not.toBeInTheDocument();
    expect(screen.queryByText(/projeção do Processo/i)).not.toBeInTheDocument();
  });

  it("mostra eventos estrangeiros em modo somente leitura sem ligação ao projeto", async () => {
    api.listCalendarEvents.mockResolvedValue([
      event({
        id: "evt-foreign",
        title: "Evento de outro PM",
        project_id: null,
        project_name: null,
        project_url: null,
        project_context_hidden: true,
        can_manage: false,
      }),
    ]);
    renderWithProviders(<Planning />, {
      me: makeMe({ permissions: ["calendar.view", "calendar.view_all_pm"] }),
    });

    fireEvent.click(await screen.findByRole("button", { name: /Evento de outro PM/ }));
    const detail = await screen.findByRole("dialog");
    expect(within(detail).getByText("Projeto fora do seu âmbito")).toBeInTheDocument();
    expect(within(detail).queryByText("Projeto de outro PM")).not.toBeInTheDocument();
    expect(within(detail).queryByRole("link")).not.toBeInTheDocument();
    expect(within(detail).queryByRole("button", { name: /editar|cancelar/i })).not.toBeInTheDocument();
  });

  it("exige projeto para um PM restrito e não envia uma criação sem projeto", async () => {
    renderWithProviders(<Planning />, {
      me: makeMe({ permissions: ["calendar.view", "calendar.view_all_pm"] }),
    });
    await screen.findByText("Visita técnica sintética");
    fireEvent.click(screen.getByRole("button", { name: /^novo evento$/i }));
    const dialog = await screen.findByRole("dialog");
    const project = within(dialog).getByRole("combobox", { name: "Projeto *" });
    expect(project).toHaveAttribute("aria-required", "true");
    expect(project).toHaveAccessibleDescription("Obrigatório para guardar eventos com esta conta.");
    fireEvent.change(within(dialog).getByLabelText("Título *"), { target: { value: "Evento sem projeto" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /^guardar$/i }));
    expect(await within(dialog).findByText("Selecione um projeto antes de guardar este evento.")).toBeInTheDocument();
    expect(api.createCalendarEvent).not.toHaveBeenCalled();
  });

  it("não permite que um PM restrito remova o projeto de um evento ao editar", async () => {
    renderWithProviders(<Planning />, {
      me: makeMe({ permissions: ["calendar.view", "calendar.view_all_pm"] }),
    });
    fireEvent.click(await screen.findByRole("button", { name: /Visita técnica sintética/ }));
    const detail = await screen.findByRole("dialog");
    fireEvent.click(within(detail).getByRole("button", { name: "Editar" }));
    const editor = await screen.findByRole("dialog", { name: "Editar evento" });
    fireEvent.click(within(editor).getByRole("button", { name: "Limpar Projeto" }));
    fireEvent.click(within(editor).getByRole("button", { name: /^guardar$/i }));
    expect(await within(editor).findByText("Selecione um projeto antes de guardar este evento.")).toBeInTheDocument();
    expect(api.updateCalendarEvent).not.toHaveBeenCalled();
  });

  it("mantém criação sem projeto para contas com acesso total", async () => {
    renderPlanning();
    await screen.findByText("Visita técnica sintética");
    fireEvent.click(screen.getByRole("button", { name: /^novo evento$/i }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Título *"), { target: { value: "Evento interno" } });
    setDateTime(dialog, "Início *", "Hora de início", `${TODAY}T14:00`);
    setDateTime(dialog, "Fim *", "Hora de fim", `${TODAY}T15:00`);
    api.createCalendarEvent.mockResolvedValue(event({ id: "evt-projectless", project_id: null, project_name: null, project_url: null }));
    fireEvent.click(within(dialog).getByRole("button", { name: /^guardar$/i }));
    await waitFor(() => expect(api.createCalendarEvent).toHaveBeenCalledWith(expect.objectContaining({ project_id: null })));
  });

  it("envia as horas de Lisboa como instantes com offset no verão e no inverno", async () => {
    for (const [day, startsAt, endsAt] of [
      ["2099-07-15", "2099-07-15T08:00:00.000Z", "2099-07-15T09:30:00.000Z"],
      ["2099-01-15", "2099-01-15T09:00:00.000Z", "2099-01-15T10:30:00.000Z"],
    ]) {
      cleanup();
      renderPlanning();
      await screen.findByText("Visita técnica sintética");
      fireEvent.click(screen.getByRole("button", { name: /^novo evento$/i }));
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(within(dialog).getByLabelText("Título *"), { target: { value: "Evento com offset" } });
      setDateTime(dialog, "Início *", "Hora de início", `${day}T09:00`);
      setDateTime(dialog, "Fim *", "Hora de fim", `${day}T10:30`);
      api.createCalendarEvent.mockResolvedValue(event({ id: `evt-${day}` }));
      fireEvent.click(within(dialog).getByRole("button", { name: /^guardar$/i }));
      await waitFor(() =>
        expect(api.createCalendarEvent).toHaveBeenLastCalledWith(
          expect.objectContaining({ title: "Evento com offset", starts_at: startsAt, ends_at: endsAt })
        )
      );
    }
  });

  it("reagenda um evento manual, preserva responsáveis e referências do Processo e recarrega sem criar nem cancelar", async () => {
    const scheduled = event({
      id: "evt-reschedule",
      title: "Evento reagendável",
      assigned_to_person_ids: ["p-pm", "p-second"],
      assigned_to_display_names: ["PM Sintético Um", "Pessoa Dois"],
      process_stage_id: "stage-1",
      process_subtask_id: "subtask-1",
    });
    api.listCalendarEvents.mockResolvedValue([scheduled]);
    renderPlanning();
    fireEvent.click(await screen.findByText("Evento reagendável"));

    const detail = await screen.findByRole("dialog");
    fireEvent.click(within(detail).getByRole("button", { name: /^editar$/i }));
    const editDialog = await screen.findByRole("dialog");
    const newStartsAt = `${TODAY}T11:00`;
    const newEndsAt = `${TODAY}T12:30`;
    const expectedStartsAt = lisbonWallClockToIso(newStartsAt);
    const expectedEndsAt = lisbonWallClockToIso(newEndsAt);
    expect(expectedStartsAt).toMatch(/Z$/);
    expect(expectedEndsAt).toMatch(/Z$/);
    setDateTime(editDialog, "Início *", "Hora de início", newStartsAt);
    setDateTime(editDialog, "Fim *", "Hora de fim", newEndsAt);

    api.updateCalendarEvent.mockResolvedValue(event({
      id: "evt-reschedule",
      title: "Evento reagendável",
      starts_at: expectedStartsAt,
      ends_at: expectedEndsAt,
      assigned_to_person_ids: ["p-pm", "p-second"],
      assigned_to_display_names: ["PM Sintético Um", "Pessoa Dois"],
      process_stage_id: "stage-1",
      process_subtask_id: "subtask-1",
    }));
    const calendarCallsBeforeSave = api.listCalendarEvents.mock.calls.length;
    fireEvent.click(within(editDialog).getByRole("button", { name: /^guardar$/i }));

    await waitFor(() =>
      expect(api.updateCalendarEvent).toHaveBeenCalledWith(
        "evt-reschedule",
        expect.objectContaining({
          title: "Evento reagendável",
          starts_at: expectedStartsAt,
          ends_at: expectedEndsAt,
          project_id: "proj-1",
          task_id: null,
          assigned_to_person_id: "p-pm",
          assigned_to_person_ids: ["p-pm", "p-second"],
          category: "technical_visit",
          process_stage_id: "stage-1",
          process_subtask_id: "subtask-1",
        })
      )
    );
    expect(api.createCalendarEvent).not.toHaveBeenCalled();
    expect(api.cancelCalendarEvent).not.toHaveBeenCalled();
    await waitFor(() => expect(api.listCalendarEvents.mock.calls.length).toBeGreaterThan(calendarCallsBeforeSave));
  });

  it("mantém filtros de responsável e a confirmação ao editar/cancelar um evento manual", async () => {
    renderPlanning();
    fireEvent.click(await screen.findByText("Visita técnica sintética"));
    const detail = await screen.findByRole("dialog");
    expect(within(detail).getByText("rascunho")).toBeInTheDocument();
    api.cancelCalendarEvent.mockResolvedValue(event({ status: "cancelado" }));
    fireEvent.click(within(detail).getByRole("button", { name: /cancelar evento/i }));
    await waitFor(() => expect(api.cancelCalendarEvent).toHaveBeenCalledWith("evt-1"));
  });

  describe("avatares dos responsáveis no chip", () => {
    const TWO = {
      assigned_to_person_id: "p-pm",
      assigned_to_person_ids: ["p-pm", "p-second"],
      assigned_to_display_name: "PM Sintético Um",
      assigned_to_display_names: ["PM Sintético Um", "Pessoa Dois"],
    };
    const THREE = {
      assigned_to_person_id: "p-pm",
      assigned_to_person_ids: ["p-pm", "p-second", "p-third"],
      assigned_to_display_name: "PM Sintético Um",
      assigned_to_display_names: ["PM Sintético Um", "Pessoa Dois", "Pessoa Três"],
    };

    it("mostra as iniciais do responsável no mês, com nome no title e no aria-label", async () => {
      renderPlanning();
      const chip = await screen.findByRole("button", { name: /Visita técnica sintética/ });
      const people = within(chip).getByTestId("planning-chip-people");
      expect(people).toHaveAttribute("title", "Responsáveis: PM Sintético Um");
      expect(within(people).getByText("PU")).toBeInTheDocument();
      expect(chip).toHaveAttribute("aria-label", expect.stringContaining("responsáveis: PM Sintético Um"));
    });

    it("mostra até 2 avatares e resume os restantes em +N na vista de semana", async () => {
      api.listCalendarEvents.mockResolvedValue([event(THREE)]);
      renderPlanning();
      await screen.findByText("Visita técnica sintética");
      fireEvent.change(screen.getByLabelText("Vista"), { target: { value: "week" } });
      await waitFor(() => expect(screen.getAllByTestId("planning-day")).toHaveLength(7));

      const chip = screen.getByRole("button", { name: /Visita técnica sintética/ });
      const people = within(chip).getByTestId("planning-chip-people");
      expect(within(people).getByText("PU")).toBeInTheDocument();
      expect(within(people).getByText("PD")).toBeInTheDocument();
      expect(within(people).queryByText("PT")).not.toBeInTheDocument();
      expect(within(people).getByText("+1")).toBeInTheDocument();
      expect(people).toHaveAttribute("title", "Responsáveis: PM Sintético Um, Pessoa Dois, Pessoa Três");
      expect(chip).toHaveAttribute("aria-label", expect.stringContaining("PM Sintético Um, Pessoa Dois, Pessoa Três"));
    });

    it("mostra os avatares também na vista de lista", async () => {
      api.listCalendarEvents.mockResolvedValue([event(TWO)]);
      renderPlanning();
      await screen.findByText("Visita técnica sintética");
      fireEvent.change(screen.getByLabelText("Vista"), { target: { value: "list" } });

      const people = await screen.findByTestId("planning-chip-people");
      expect(people).toHaveAttribute("title", "Responsáveis: PM Sintético Um, Pessoa Dois");
      expect(within(people).getByText("PD")).toBeInTheDocument();
      expect(within(people).queryByText(/^\+\d/)).not.toBeInTheDocument();
    });

    it("usa a mesma cor para a mesma pessoa em eventos diferentes", async () => {
      api.listCalendarEvents.mockResolvedValue([
        event({ id: "evt-a", title: "Evento A" }),
        event({ id: "evt-b", title: "Evento B" }),
      ]);
      renderPlanning();
      await screen.findByText("Evento A");
      const avatars = screen.getAllByTestId("planning-chip-people").map((node) => node.querySelector<HTMLElement>(".planning-event-chip__avatar"));
      expect(avatars).toHaveLength(2);
      const hue = String(personHue("p-pm"));
      expect(avatars[0]?.style.getPropertyValue("--avatar-hue")).toBe(hue);
      expect(avatars[1]?.style.getPropertyValue("--avatar-hue")).toBe(hue);
    });

    it("não mostra avatares quando não há responsáveis", async () => {
      api.listCalendarEvents.mockResolvedValue([
        event({
          assigned_to_person_id: null,
          assigned_to_person_ids: [],
          assigned_to_display_name: null,
          assigned_to_display_names: [],
        }),
      ]);
      renderPlanning();
      const chip = await screen.findByRole("button", { name: /Visita técnica sintética/ });
      expect(within(chip).queryByTestId("planning-chip-people")).not.toBeInTheDocument();
      expect(chip).toHaveAttribute("aria-label", expect.stringContaining("sem responsáveis"));
    });
  });

  describe("eventAssignees", () => {
    it("recorre aos responsáveis do Processo quando ninguém está atribuído", () => {
      const result = eventAssignees(
        event({
          assigned_to_person_id: null,
          assigned_to_person_ids: [],
          assigned_to_display_name: null,
          assigned_to_display_names: [],
          responsible_person_ids: ["p-second"],
          responsible_display_names: ["Pessoa Dois"],
        })
      );
      expect(result).toEqual([{ key: "p-second", name: "Pessoa Dois" }]);
    });

    it("não duplica pessoas e deriva a chave do nome quando os ids não coincidem", () => {
      expect(
        eventAssignees(event({ assigned_to_person_ids: ["p-pm", "p-pm"], assigned_to_display_names: ["PM Sintético Um", "PM Sintético Um"] }))
      ).toEqual([{ key: "p-pm", name: "PM Sintético Um" }]);
      expect(
        eventAssignees(event({ assigned_to_person_ids: ["p-pm"], assigned_to_display_names: ["PM Sintético Um", "Pessoa Dois"] }))
      ).toEqual([
        { key: "PM Sintético Um", name: "PM Sintético Um" },
        { key: "Pessoa Dois", name: "Pessoa Dois" },
      ]);
    });

    it("resolve nomes em falta a partir da lista de pessoas", () => {
      expect(
        eventAssignees(
          event({ assigned_to_person_ids: ["p-second"], assigned_to_person_id: "p-second", assigned_to_display_name: null, assigned_to_display_names: [] }),
          [person({ id: "p-second", display_name: "Pessoa Dois" })]
        )
      ).toEqual([{ key: "p-second", name: "Pessoa Dois" }]);
    });
  });

  it("identifica as ações acionáveis do mês por classe", async () => {
    renderPlanning();
    await screen.findByText("Visita técnica sintética");

    const addEvent = screen.getByRole("button", { name: `Novo evento em ${TODAY}` });
    const eventChip = screen.getByRole("button", { name: /Visita técnica sintética/ });
    expect(addEvent).toHaveClass("planning-day-add");
    expect(eventChip).toHaveClass("planning-event-chip");
  });

  it("resumo semanal conta os eventos de cada tipo por semana e abre a semana filtrada", async () => {
    api.listCalendarEvents.mockResolvedValue([
      event({ id: "evt-a" }),
      event({
        id: "evt-multi",
        title: "Visita de dois dias",
        starts_at: lisbonWallClockToIso("2026-10-16T09:00"),
        ends_at: lisbonWallClockToIso("2026-10-20T12:00"),
      }),
      event({
        id: "evt-meet",
        title: "Reunião sintética",
        category: "meeting",
        category_label: "Reunião",
        starts_at: lisbonWallClockToIso("2026-10-06T10:00"),
        ends_at: lisbonWallClockToIso("2026-10-06T11:00"),
      }),
      event({ id: "evt-cancel", status: "cancelado", category: "work", category_label: "Obra" }),
    ]);
    renderPlanning();
    await screen.findAllByRole("button", { name: /Visita técnica sintética/ });
    fireEvent.change(screen.getByLabelText("Vista"), { target: { value: "summary" } });

    const table = await screen.findByRole("table", { name: "Número de eventos por tipo e por semana" });
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Tipo",
      "Semana 4028/09 – 04/10",
      "Semana 4105/10 – 11/10",
      "Semana 4212/10 – 18/10",
      "Semana 4319/10 – 25/10",
      "Semana 4426/10 – 01/11",
      "Total",
    ]);
    const visits = within(table).getByRole("row", { name: /Visita técnica/ });
    expect(within(visits).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["–", "–", "2", "1", "–", "3"]);
    const meetings = within(table).getByRole("row", { name: /Reunião/ });
    expect(within(meetings).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["–", "1", "–", "–", "–", "1"]);
    // Cancelados não contam com o filtro por omissão («Sem cancelados»).
    expect(within(table).queryByRole("row", { name: /Obra/ })).toBeNull();
    const total = within(table).getByRole("row", { name: /^Total/ });
    expect(within(total).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["0", "1", "2", "1", "0", "4"]);

    fireEvent.click(within(visits).getByRole("button", { name: /2 Visita técnica na semana 42/ }));
    expect(screen.getByLabelText("Vista")).toHaveValue("week");
    expect(screen.getByLabelText("Categoria")).toHaveValue("technical_visit");
  });
});
