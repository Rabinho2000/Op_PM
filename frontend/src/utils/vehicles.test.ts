import { describe, expect, it } from "vitest";
import type { Vehicle, VehicleBooking } from "../api/client";
import { addDaysIso, isoToLisbonWallClock, lisbonWallClockToIso } from "./dates";
import { dayLabel, findClash, lastDay, mondayOf, periodLabel, placeBookings, suggestSlot, toLocalBooking, vehicleState } from "./vehicles";

let id = 0;
function booking(start: string, end: string, extra: Partial<VehicleBooking> = {}) {
  return toLocalBooking({
    id: `b${++id}`, vehicle_id: "v1", driver_name: "Rui", is_mine: false, destination: "Braga", status: "reservada",
    start_at: lisbonWallClockToIso(start), end_at: lisbonWallClockToIso(end), ...extra,
  });
}
const week = (monday: string) => Array.from({ length: 7 }, (_, i) => addDaysIso(monday, i));
const NOW = "2026-12-22T11:40";

describe("horas de Lisboa", () => {
  it("vai e volta no inverno e no verão", () => {
    for (const local of ["2026-12-22T09:00", "2026-07-15T09:00", "2026-07-15T00:30"]) {
      expect(isoToLisbonWallClock(lisbonWallClockToIso(local))).toBe(local);
    }
  });
});

describe("rótulos", () => {
  it("dá nomes aos dias próximos e data aos outros", () => {
    const today = "2026-12-31";
    expect([-1, 0, 1, 2].map((d) => dayLabel(addDaysIso(today, d), today))).toEqual(["ontem", "hoje", "amanhã", "sáb 2/1"]);
  });
  it("mostra os dias só quando a reserva passa de um dia", () => {
    expect(periodLabel(booking("2026-12-22T09:00", "2026-12-22T18:00"), "2026-12-22")).toBe("09:00–18:00");
    expect(periodLabel(booking("2026-12-22T08:00", "2026-12-23T18:00"), "2026-12-22")).toBe("hoje 08:00 → amanhã 18:00");
  });
  it("a semana começa à segunda", () => {
    expect(mondayOf("2026-12-27")).toBe("2026-12-21");
    expect(mondayOf("2026-12-28")).toBe("2026-12-28");
  });
  it("uma entrega à meia-noite não ocupa o dia seguinte", () => {
    expect(lastDay(booking("2026-12-22T09:00", "2026-12-23T00:00"))).toBe("2026-12-22");
  });
});

describe("placeBookings", () => {
  it("empilha o mesmo dia, reaproveita linhas e corta nas pontas da semana", () => {
    const placed = placeBookings(
      [
        booking("2026-12-18T09:00", "2026-12-21T12:00"),
        booking("2026-12-21T14:00", "2026-12-21T18:00"),
        booking("2026-12-22T09:00", "2026-12-23T18:00"),
        booking("2026-12-27T09:00", "2026-12-29T18:00"),
        booking("2026-12-28T09:00", "2026-12-28T18:00"),
      ],
      week("2026-12-21")
    );
    expect(placed.map(({ lane, first, last, continuesBefore, continuesAfter }) => [lane, first, last, continuesBefore, continuesAfter])).toEqual([
      [0, 0, 0, true, false],
      [1, 0, 0, false, false],
      [0, 1, 2, false, false],
      [0, 6, 6, false, true],
    ]);
  });
});

describe("suggestSlot", () => {
  it("propõe das 9 às 18, ou a partir da próxima meia hora se for hoje", () => {
    expect(suggestSlot([], "v1", "2026-12-24", NOW)).toEqual({ startLocal: "2026-12-24T09:00", endLocal: "2026-12-24T18:00" });
    expect(suggestSlot([], "v1", "2026-12-22", NOW)).toEqual({ startLocal: "2026-12-22T12:00", endLocal: "2026-12-22T18:00" });
  });
  it("encaixa entre reservas e ignora as terminadas e as de outras viaturas", () => {
    const others = [
      booking("2026-12-24T09:00", "2026-12-24T11:00"),
      booking("2026-12-24T14:00", "2026-12-24T18:00"),
      booking("2026-12-24T11:00", "2026-12-24T12:00", { status: "terminada" }),
      booking("2026-12-24T11:00", "2026-12-24T12:00", { vehicle_id: "v2" }),
    ];
    expect(suggestSlot(others, "v1", "2026-12-24", NOW)).toEqual({ startLocal: "2026-12-24T11:00", endLocal: "2026-12-24T14:00" });
  });
  it("com o dia cheio mantém a proposta, que o formulário marca como conflito", () => {
    const full = [booking("2026-12-23T08:00", "2026-12-25T18:00")];
    const slot = suggestSlot(full, "v1", "2026-12-24", NOW);
    expect(slot.startLocal).toBe("2026-12-24T09:00");
    expect(findClash(full, { vehicleId: "v1", ...slot })).toBe(full[0]);
  });
  it("à noite nunca propõe uma entrega antes do levantamento", () => {
    for (const now of ["2026-12-22T18:10", "2026-12-22T22:45", "2026-12-22T23:50"]) {
      const slot = suggestSlot([], "v1", "2026-12-22", now);
      expect(slot.endLocal > slot.startLocal).toBe(true);
    }
  });
});

describe("findClash", () => {
  it("reservas encostadas não chocam e a própria não conta", () => {
    const mine = booking("2026-12-24T09:00", "2026-12-24T13:00");
    expect(findClash([mine], { vehicleId: "v1", startLocal: "2026-12-24T13:00", endLocal: "2026-12-24T18:00" })).toBeUndefined();
    expect(findClash([mine], { vehicleId: "v1", startLocal: "2026-12-24T12:00", endLocal: "2026-12-24T18:00", skipId: mine.id })).toBeUndefined();
    expect(findClash([mine], { vehicleId: "v1", startLocal: "2026-12-24T12:00", endLocal: "2026-12-24T18:00" })).toBe(mine);
  });
});

describe("vehicleState", () => {
  const vehicle: Vehicle = { id: "v1", name: "Carro", plate: "AA-00-01", location: "", range_km: null, current: null, next: null };
  const now = new Date(lisbonWallClockToIso(NOW));
  it("distingue livre, por levantar, em uso e atrasado", () => {
    expect(vehicleState(vehicle, now)).toBe("free");
    expect(vehicleState({ ...vehicle, next: booking("2026-12-22T14:00", "2026-12-22T18:00") }, now)).toBe("free");
    expect(vehicleState({ ...vehicle, next: booking("2026-12-22T09:00", "2026-12-22T18:00") }, now)).toBe("waiting");
    expect(vehicleState({ ...vehicle, current: booking("2026-12-22T09:00", "2026-12-22T18:00") }, now)).toBe("out");
    expect(vehicleState({ ...vehicle, current: booking("2026-12-22T09:00", "2026-12-22T11:00") }, now)).toBe("late");
  });
});
