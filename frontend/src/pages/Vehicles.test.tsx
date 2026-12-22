import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type VehicleBooking, type VehicleOverview } from "../api/client";
import { renderWithProviders } from "../test/render";
import Vehicles from "./Vehicles";

const api = vi.hoisted(() => ({
  getVehicles: vi.fn(),
  listVehicleBookings: vi.fn(),
  createVehicleBooking: vi.fn(),
  updateVehicleBooking: vi.fn(),
  releaseVehicleBooking: vi.fn(),
  startVehicleTrip: vi.fn(),
  finishVehicleTrip: vi.fn(),
}));

vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  ...api,
}));

// Terça-feira, 11:40 em Lisboa (inverno = UTC).
const NOW = "2026-12-22T11:40:00Z";
const OFFICE = "Garagem do escritório";

const booking = (extra: Partial<VehicleBooking>): VehicleBooking => ({
  id: "b1", vehicle_id: "duster", driver_name: "Rui", is_mine: false, destination: "Braga", status: "reservada",
  start_at: "2026-12-22T14:00:00Z", end_at: "2026-12-22T18:00:00Z", ...extra,
});

const mineActive = booking({
  id: "mine", driver_name: "Ana", is_mine: true, destination: "Évora", status: "em_viagem",
  start_at: "2026-12-22T09:00:00Z",
});
const mineToday = booking({ id: "today", vehicle_id: "corsa", driver_name: "Ana", is_mine: true, destination: "Sintra" });
const otherActive = booking({
  id: "other", vehicle_id: "transit", status: "em_viagem",
  start_at: "2026-12-21T08:00:00Z", end_at: "2026-12-23T18:00:00Z",
});

function setup(bookings: VehicleBooking[], sampleData = false) {
  const names = { duster: "Dacia Duster", transit: "Ford Transit", corsa: "Opel Corsa" };
  const overview: VehicleOverview = {
    office_location: OFFICE,
    sample_data: sampleData,
    vehicles: Object.entries(names).map(([id, name], i) => ({
      id, name, plate: `AA-00-0${i + 1}`, location: OFFICE, range_km: 300,
      current: bookings.find((b) => b.vehicle_id === id && b.status === "em_viagem") ?? null,
      next: bookings.find((b) => b.vehicle_id === id && b.status === "reservada") ?? null,
    })),
  };
  api.getVehicles.mockResolvedValue(overview);
  api.listVehicleBookings.mockResolvedValue(bookings);
  renderWithProviders(<Vehicles />);
}

const card = (name: string) => screen.findByRole("article", { name });
const click = (name: string | RegExp, scope: HTMLElement = document.body) =>
  fireEvent.click(within(scope).getByRole("button", { name }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("Viaturas", () => {
  it("mostra quem tem cada carro e pede a semana de segunda a domingo", async () => {
    setup([mineActive, otherActive]);
    expect(within(await card("Dacia Duster")).getByText("Ana (tu)")).toBeInTheDocument();
    const transit = await card("Ford Transit");
    expect(within(transit).getByText("Rui")).toBeInTheDocument();
    expect(within(transit).getByText("Entrega amanhã às 18:00")).toBeInTheDocument();
    expect(within(await card("Opel Corsa")).getByText("Livre todo o dia")).toBeInTheDocument();
    expect(api.listVehicleBookings).toHaveBeenCalledWith("2026-12-21", "2026-12-27");
  });

  it("em beta avisa, na página e no formulário, que as reservas não contam", async () => {
    setup([], true);
    click("Usar agora", await card("Dacia Duster"));
    expect(screen.getByText(/as reservas feitas aqui não contam/)).toBeInTheDocument();
    expect(screen.getByTestId("vehicle-alarm")).toBeInTheDocument();
    expect(within(screen.getByRole("dialog")).getByText(/não reserva o carro a sério/)).toBeInTheDocument();
  });

  it("com dados reais não mostra o aviso de teste", async () => {
    setup([]);
    await card("Dacia Duster");
    expect(screen.queryByText(/não contam/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("vehicle-alarm")).not.toBeInTheDocument();
  });

  it("termina a viagem só com a autonomia e deixa corrigir", async () => {
    setup([mineActive]);
    api.finishVehicleTrip.mockResolvedValue({ ...mineActive, status: "terminada" });
    click("Terminar viagem", await card("Dacia Duster"));
    const dialog = screen.getByRole("dialog");
    click("Terminar viagem", dialog);
    expect(within(dialog).getByRole("alert")).toHaveTextContent("autonomia");
    expect(api.finishVehicleTrip).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText("Autonomia no painel (km)"), { target: { value: "230" } });
    click("Terminar viagem", dialog);
    await waitFor(() =>
      expect(api.finishVehicleTrip).toHaveBeenCalledWith("mine", { location: OFFICE, range_km: 230, note: "" })
    );
    fireEvent.click(await screen.findByRole("button", { name: "Corrigir" }));
    expect(screen.getByRole("dialog", { name: /Corrigir viagem/ })).toBeInTheDocument();
  });

  it("noutro sítio, a morada é obrigatória", async () => {
    setup([mineActive]);
    click("Terminar viagem", await card("Dacia Duster"));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByLabelText("Noutro sítio"));
    fireEvent.change(within(dialog).getByLabelText("Autonomia no painel (km)"), { target: { value: "90" } });
    click("Terminar viagem", dialog);
    expect(within(dialog).getByRole("alert")).toHaveTextContent("onde ficou o carro");
    expect(api.finishVehicleTrip).not.toHaveBeenCalled();
  });

  it("usar agora envia início nulo e propõe entregar antes da reserva seguinte", async () => {
    setup([booking({})]);
    api.createVehicleBooking.mockResolvedValue({ ...mineActive, end_at: "2026-12-22T14:00:00Z" });
    click("Usar agora", await card("Dacia Duster"));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Destino"), { target: { value: " Évora " } });
    click("Iniciar viagem", dialog);
    await waitFor(() =>
      expect(api.createVehicleBooking).toHaveBeenCalledWith({
        vehicle_id: "duster", start_at: null, end_at: "2026-12-22T14:00:00.000Z", destination: "Évora",
      })
    );
  });

  it("avisa logo do conflito e não deixa reservar", async () => {
    setup([booking({ start_at: "2026-12-24T08:00:00Z", end_at: "2026-12-24T19:00:00Z" })]);
    await card("Dacia Duster");
    fireEvent.click(screen.getByRole("button", { name: "Reservar Dacia Duster, qui 24/12" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("alert")).toHaveTextContent("já está com Rui: qui 24/12, 08:00–19:00");
    expect(within(dialog).getByRole("button", { name: "Reservar" })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("Viatura"), { target: { value: "corsa" } });
    expect(within(dialog).getByRole("button", { name: "Reservar" })).toBeEnabled();
  });

  it("um conflito que só o servidor vê aparece no formulário, sem o fechar", async () => {
    setup([]);
    api.createVehicleBooking.mockRejectedValue(new ApiError(409, "Dacia Duster: ainda está com Rui."));
    click("Usar agora", await card("Dacia Duster"));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Destino"), { target: { value: "Évora" } });
    click("Iniciar viagem", dialog);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("ainda está com Rui");
  });

  it("inicia a própria reserva de hoje", async () => {
    setup([mineToday]);
    api.startVehicleTrip.mockResolvedValue({ ...mineToday, status: "em_viagem" });
    click("Iniciar viagem", await card("Opel Corsa"));
    await waitFor(() => expect(api.startVehicleTrip).toHaveBeenCalledWith("today"));
  });

  it("liberta a própria reserva e permite repor", async () => {
    setup([mineToday]);
    api.releaseVehicleBooking.mockResolvedValue(undefined);
    api.createVehicleBooking.mockResolvedValue(mineToday);
    await card("Opel Corsa");
    fireEvent.click((await screen.findAllByTitle(/Sintra/))[0]);
    click("Libertar viatura", screen.getByRole("dialog"));
    await waitFor(() => expect(api.releaseVehicleBooking).toHaveBeenCalledWith("today"));
    fireEvent.click(await screen.findByRole("button", { name: "Repor" }));
    await waitFor(() =>
      expect(api.createVehicleBooking).toHaveBeenCalledWith({
        vehicle_id: "corsa", start_at: mineToday.start_at, end_at: mineToday.end_at, destination: "Sintra",
      })
    );
  });

  it("as reservas dos outros só se consultam", async () => {
    setup([otherActive]);
    await card("Ford Transit");
    fireEvent.click((await screen.findAllByTitle(/Braga/))[0]);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Em viagem")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /Terminar|Libertar|lterar/ })).not.toBeInTheDocument();
  });

  it("sem servidor mostra o erro e deixa tentar outra vez", async () => {
    api.getVehicles.mockRejectedValue(new Error("rede"));
    api.listVehicleBookings.mockResolvedValue([]);
    renderWithProviders(<Vehicles />);
    expect(await screen.findByText("Não foi possível carregar as viaturas.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Tentar novamente/ })).toBeInTheDocument();
  });
});
