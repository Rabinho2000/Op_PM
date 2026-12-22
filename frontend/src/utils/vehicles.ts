// Regras de apresentação das viaturas — funções puras (ver vehicles.test.ts).
// "Local" é sempre a hora de Lisboa em "AAAA-MM-DDTHH:MM": compara-se como texto.
import type { Vehicle, VehicleBooking } from "../api/client";
import { addDaysIso, isoToLisbonWallClock, weekdayShortPt } from "./dates";

export interface LocalBooking extends VehicleBooking {
  startLocal: string;
  endLocal: string;
}

export const dayOf = (local: string) => local.slice(0, 10);
export const timeOf = (local: string) => local.slice(11, 16);

export function toLocalBooking(booking: VehicleBooking): LocalBooking {
  return {
    ...booking,
    startLocal: isoToLisbonWallClock(booking.start_at),
    endLocal: isoToLisbonWallClock(booking.end_at),
  };
}

/** Último dia ocupado: uma entrega à meia-noite não ocupa o dia seguinte. */
export function lastDay(booking: LocalBooking): string {
  const day = dayOf(booking.endLocal);
  return timeOf(booking.endLocal) === "00:00" && day > dayOf(booking.startLocal) ? addDaysIso(day, -1) : day;
}

export function mondayOf(day: string): string {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDaysIso(day, -((weekday + 6) % 7));
}

export function dayLabel(day: string, today: string): string {
  if (day === today) return "hoje";
  if (day === addDaysIso(today, 1)) return "amanhã";
  if (day === addDaysIso(today, -1)) return "ontem";
  return `${weekdayShortPt(day)} ${Number(day.slice(8, 10))}/${Number(day.slice(5, 7))}`;
}

/** "09:00–18:00" no mesmo dia; "hoje 08:00 → amanhã 18:00" em vários. */
export function periodLabel(booking: LocalBooking, today: string): string {
  const [from, to] = [dayOf(booking.startLocal), dayOf(booking.endLocal)];
  if (from === to) return `${timeOf(booking.startLocal)}–${timeOf(booking.endLocal)}`;
  return `${dayLabel(from, today)} ${timeOf(booking.startLocal)} → ${dayLabel(to, today)} ${timeOf(booking.endLocal)}`;
}

/** Igual, mas sempre com o dia: "amanhã, 09:00–18:00". */
export function fullPeriodLabel(booking: LocalBooking, today: string): string {
  const day = dayOf(booking.startLocal);
  const period = periodLabel(booking, today);
  return day === dayOf(booking.endLocal) ? `${dayLabel(day, today)}, ${period}` : period;
}

export interface PlacedBooking {
  booking: LocalBooking;
  lane: number;
  /** Índices do primeiro e do último dia visíveis, ambos incluídos. */
  first: number;
  last: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
}

/** Arruma as reservas de uma viatura em linhas, sem sobrepor dias. */
export function placeBookings(bookings: LocalBooking[], days: string[]): PlacedBooking[] {
  const [weekStart, weekEnd] = [days[0], days[days.length - 1]];
  const laneEnds: number[] = [];
  return bookings
    .filter((b) => dayOf(b.startLocal) <= weekEnd && lastDay(b) >= weekStart)
    .sort((a, b) => a.startLocal.localeCompare(b.startLocal))
    .map((booking) => {
      const continuesBefore = dayOf(booking.startLocal) < weekStart;
      const continuesAfter = lastDay(booking) > weekEnd;
      const first = continuesBefore ? 0 : days.indexOf(dayOf(booking.startLocal));
      const last = continuesAfter ? days.length - 1 : days.indexOf(lastDay(booking));
      let lane = laneEnds.findIndex((end) => end < first);
      if (lane === -1) lane = laneEnds.length;
      laneEnds[lane] = last;
      return { booking, lane, first, last, continuesBefore, continuesAfter };
    });
}

export function findClash(
  bookings: LocalBooking[],
  slot: { vehicleId: string; startLocal: string; endLocal: string; skipId?: string }
): LocalBooking | undefined {
  return bookings
    .filter(
      (b) =>
        b.vehicle_id === slot.vehicleId &&
        b.id !== slot.skipId &&
        b.status !== "terminada" &&
        b.startLocal < slot.endLocal &&
        b.endLocal > slot.startLocal
    )
    .sort((a, b) => a.startLocal.localeCompare(b.startLocal))[0];
}

const DAY_START = "09:00";
const DAY_END = "18:00";
const LAST_TIME = "23:30";

function nextHalfHour(time: string): string {
  const [h, m] = time.split(":").map(Number);
  const total = Math.min(Math.ceil((h * 60 + m) / 30) * 30, 23 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/** Primeira proposta de horário livre num dia: das 9 às 18, encolhida às reservas que já existem. */
export function suggestSlot(
  bookings: LocalBooking[],
  vehicleId: string,
  day: string,
  nowLocal: string
): { startLocal: string; endLocal: string } {
  const busy = bookings
    .filter((b) => b.vehicle_id === vehicleId && b.status !== "terminada")
    .sort((a, b) => a.startLocal.localeCompare(b.startLocal));
  let start = `${day}T${DAY_START}`;
  if (day === dayOf(nowLocal) && start < nowLocal) start = `${day}T${nextHalfHour(timeOf(nowLocal))}`;
  const original = start;
  for (const b of busy) {
    if (b.startLocal <= start && b.endLocal > start) start = b.endLocal;
  }
  // Sem espaço até ao fim do dia de trabalho: fica a proposta normal e o formulário mostra o conflito.
  if (start !== original && (dayOf(start) !== day || timeOf(start) >= DAY_END)) start = original;
  let end = timeOf(start) < DAY_END ? `${day}T${DAY_END}` : `${day}T${LAST_TIME}`;
  const next = busy.find((b) => b.startLocal > start);
  if (next && next.startLocal < end) end = next.startLocal;
  return { startLocal: start, endLocal: end };
}

export type VehicleState = "free" | "waiting" | "out" | "late";

/** `waiting`: a hora da reserva já começou, mas ainda ninguém levantou a viatura. */
export function vehicleState(vehicle: Vehicle, now: Date): VehicleState {
  if (vehicle.current) return new Date(vehicle.current.end_at) < now ? "late" : "out";
  return vehicle.next && new Date(vehicle.next.start_at) <= now ? "waiting" : "free";
}
