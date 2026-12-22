import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createVehicleBooking,
  errorMessage,
  getVehicles,
  listVehicleBookings,
  releaseVehicleBooking,
  startVehicleTrip,
  Vehicle,
  VehicleBooking,
  VehicleOverview,
} from "../api/client";
import Icon from "../components/Icon";
import { useToast } from "../components/Toast";
import { Alert, Badge, ErrorState, LoadingState, Modal, PageHeader, Tone } from "../components/ui";
import VehicleAlarm from "../components/VehicleAlarm";
import { BookingDraft, VehicleBookingForm, VehicleFinishForm } from "../components/VehicleForms";
import { addDaysIso, isoToLisbonWallClock, MONTHS_LONG, weekdayShortPt } from "../utils/dates";
import {
  dayLabel,
  dayOf,
  fullPeriodLabel,
  lastDay,
  LocalBooking,
  mondayOf,
  periodLabel,
  placeBookings,
  suggestSlot,
  timeOf,
  toLocalBooking,
  vehicleState,
  VehicleState,
} from "../utils/vehicles";
import "./Vehicles.css";

// As reservas vivem fora do Op_PM e também mudam pelo Telegram: além de
// recarregar depois de cada ação, a página atualiza-se sozinha.
const REFRESH_MS = 60_000;

const STATE_BADGE: Record<VehicleState, { tone: Tone; label: string }> = {
  free: { tone: "success", label: "Livre" },
  waiting: { tone: "info", label: "Reservado" },
  out: { tone: "warning", label: "Em uso" },
  late: { tone: "danger", label: "Atrasado" },
};

const STATUS_LABEL: Record<VehicleBooking["status"], string> = {
  reservada: "Reservada",
  em_viagem: "Em viagem",
  terminada: "Terminada",
};

type Dialog =
  | { kind: "booking"; draft: BookingDraft }
  | { kind: "finish"; booking: VehicleBooking }
  | { kind: "details"; booking: LocalBooking };

const driver = (booking: VehicleBooking) => (booking.is_mine ? `${booking.driver_name} (tu)` : booking.driver_name);
const bookingClass = (booking: VehicleBooking) =>
  booking.status === "terminada" ? "vehicle-booking--done" : booking.is_mine ? "vehicle-booking--mine" : "";

function weekTitle(days: string[]): string {
  const [first, last] = [days[0], days[6]];
  const month = (day: string) => MONTHS_LONG[Number(day.slice(5, 7)) - 1];
  const number = (day: string) => Number(day.slice(8, 10));
  return first.slice(0, 7) === last.slice(0, 7)
    ? `${number(first)} a ${number(last)} de ${month(last)}`
    : `${number(first)} de ${month(first)} a ${number(last)} de ${month(last)}`;
}

export default function Vehicles() {
  const { notify } = useToast();
  const [now, setNow] = useState(() => new Date());
  const nowLocal = isoToLisbonWallClock(now);
  const today = dayOf(nowLocal);
  const [day, setDay] = useState(today);
  const weekStart = mondayOf(day);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDaysIso(weekStart, i)), [weekStart]);

  const [overview, setOverview] = useState<VehicleOverview | null>(null);
  const [week, setWeek] = useState<{ start: string; bookings: LocalBooking[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const requestId = useRef(0);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    try {
      const [vehicles, bookings] = await Promise.all([
        getVehicles(),
        listVehicleBookings(weekStart, addDaysIso(weekStart, 6)),
      ]);
      if (id !== requestId.current) return;
      setOverview(vehicles);
      setWeek({ start: weekStart, bookings: bookings.map(toLocalBooking) });
      setNow(new Date());
      setError(null);
    } catch (cause) {
      if (id === requestId.current) setError(errorMessage(cause, "Não foi possível carregar as viaturas."));
    }
  }, [weekStart]);

  useEffect(() => {
    void load();
    const refresh = () => {
      if (document.visibilityState === "visible") void load();
    };
    const timer = window.setInterval(refresh, REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      requestId.current += 1;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  if (!overview) {
    return (
      <>
        <PageHeader title="Viaturas (beta)" subtitle="Quem tem cada carro e quando está livre" />
        {error ? <ErrorState message={error} onRetry={() => void load()} /> : <LoadingState rows={6} />}
      </>
    );
  }

  const { vehicles, office_location: officeLocation, sample_data: sampleData } = overview;
  const weekLoaded = week?.start === weekStart;
  const bookings = weekLoaded ? week.bookings : [];
  // As viagens em curso e as próximas reservas podem estar fora da semana visível.
  const known = [
    ...bookings,
    ...vehicles
      .flatMap((v) => [v.current, v.next])
      .filter((b): b is VehicleBooking => b !== null && !bookings.some((other) => other.id === b.id))
      .map(toLocalBooking),
  ];
  const vehicleOf = (booking: VehicleBooking) => vehicles.find((v) => v.id === booking.vehicle_id);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (cause) {
      notify(errorMessage(cause, "Não foi possível concluir."), "error");
    } finally {
      setBusy(false);
      await load();
    }
  }

  function openBooking(vehicleId: string, onDay: string) {
    setDialog({ kind: "booking", draft: { mode: "new", vehicleId, ...suggestSlot(known, vehicleId, onDay, nowLocal) } });
  }

  function useNow(vehicle: Vehicle) {
    const clock = isoToLisbonWallClock(new Date());
    const slot = suggestSlot(known, vehicle.id, dayOf(clock), clock);
    // A proposta pode começar na meia hora seguinte; aqui a viagem começa já.
    const next = known
      .filter((b) => b.vehicle_id === vehicle.id && b.status === "reservada" && b.startLocal > clock)
      .sort((a, b) => a.startLocal.localeCompare(b.startLocal))[0];
    const endLocal = next && next.startLocal < slot.endLocal ? next.startLocal : slot.endLocal;
    setDialog({ kind: "booking", draft: { mode: "now", vehicleId: vehicle.id, startLocal: clock, endLocal } });
  }

  const release = (booking: VehicleBooking) =>
    run(async () => {
      await releaseVehicleBooking(booking.id);
      setDialog(null);
      notify("Viatura libertada.", "success", {
        label: "Repor",
        onClick: () =>
          void run(async () => {
            const { vehicle_id, start_at, end_at, destination } = booking;
            await createVehicleBooking({ vehicle_id, start_at, end_at, destination });
            notify("Reserva reposta.");
          }),
      });
    });

  const start = (booking: VehicleBooking) =>
    run(async () => {
      await startVehicleTrip(booking.id);
      setDialog(null);
      notify(`Boa viagem! ${vehicleOf(booking)?.name ?? "A viatura"} está contigo.`);
    });

  function onBooked(saved: VehicleBooking, mode: BookingDraft["mode"]) {
    const local = toLocalBooking(saved);
    const name = vehicleOf(saved)?.name ?? "Viatura";
    setDialog(null);
    setDay(dayOf(local.startLocal));
    if (mode === "edit") notify("Reserva alterada.");
    else if (mode === "now") notify(`Boa viagem! ${name} está contigo.`);
    else notify(`${name}: reserva feita para ${dayLabel(dayOf(local.startLocal), today)}, às ${timeOf(local.startLocal)}.`);
    void load();
  }

  function onFinished(saved: VehicleBooking) {
    setDialog(null);
    notify("Viagem terminada. O carro já está livre.", "success", {
      label: "Corrigir",
      onClick: () => setDialog({ kind: "finish", booking: saved }),
    });
    void load();
  }

  function openDetails(booking: LocalBooking) {
    setDialog({ kind: "details", booking });
  }

  function renderCard(vehicle: Vehicle) {
    const state = vehicleState(vehicle, now);
    const { current, next } = vehicle;
    const mineToStart = !current && next?.is_mine && dayOf(isoToLisbonWallClock(next.start_at)) <= today;
    const holder = current ?? (state === "waiting" ? next : null);
    const when = (iso: string) => {
      const local = isoToLisbonWallClock(iso);
      return `${dayLabel(dayOf(local), today)} às ${timeOf(local)}`;
    };
    const nextToday = next && dayOf(isoToLisbonWallClock(next.start_at)) === today;
    const headline = holder
      ? driver(holder)
      : nextToday
        ? `Livre até às ${timeOf(isoToLisbonWallClock(next.start_at))}`
        : "Livre todo o dia";
    const detail =
      state === "late" && current
        ? `Devia ter entregado ${when(current.end_at)}`
        : current
          ? `Entrega ${when(current.end_at)}`
          : state === "waiting" && next
            ? `Reservou desde ${when(next.start_at)}, ainda não levantou`
            : next
              ? `A seguir: ${driver(next)}, ${when(next.start_at)}`
              : "Sem reservas marcadas";
    return (
      <article key={vehicle.id} className={`card vehicle-card ${current?.is_mine ? "vehicle-card--mine" : ""}`} aria-label={vehicle.name}>
        <header className="vehicle-card__head">
          <div>
            <h2>{vehicle.name}</h2>
            <span className="small muted">{vehicle.plate}</span>
          </div>
          <Badge tone={STATE_BADGE[state].tone}>{STATE_BADGE[state].label}</Badge>
        </header>
        <div>
          <p className="vehicle-card__who">{headline}</p>
          <p className="muted">{detail}</p>
        </div>
        <ul className="vehicle-card__facts">
          <li>
            <Icon name="mapPin" size={16} />
            {current ? `Destino: ${current.destination}` : vehicle.location || "Localização por registar"}
          </li>
          <li>
            <Icon name="activity" size={16} />
            {vehicle.range_km === null ? "Autonomia por registar" : `${vehicle.range_km} km de autonomia${current ? " à saída" : ""}`}
          </li>
        </ul>
        {current?.is_mine ? (
          <button type="button" className="btn btn--primary btn--block" onClick={() => setDialog({ kind: "finish", booking: current })}>
            Terminar viagem
          </button>
        ) : mineToStart && next ? (
          <button type="button" className="btn btn--primary btn--block" disabled={busy} onClick={() => void start(next)}>
            Iniciar viagem
          </button>
        ) : holder ? (
          <button type="button" className="btn btn--block" onClick={() => openBooking(vehicle.id, addDaysIso(maxDay(today, lastDay(toLocalBooking(holder))), 1))}>
            Reservar para depois
          </button>
        ) : (
          <button type="button" className="btn btn--block" onClick={() => useNow(vehicle)}>
            Usar agora
          </button>
        )}
      </article>
    );
  }

  function renderRow(vehicle: Vehicle) {
    const placed = placeBookings(bookings.filter((b) => b.vehicle_id === vehicle.id), days);
    const lanes = Math.max(1, ...placed.map((p) => p.lane + 1));
    return (
      <div key={vehicle.id} className="vehicle-week__row" style={{ gridTemplateRows: `repeat(${lanes}, auto) minmax(30px, auto)` }}>
        <div className="vehicle-week__name">
          {vehicle.name}
          <span className="small muted">{vehicle.plate}</span>
        </div>
        {days.map((d, i) => (
          <button
            key={d}
            type="button"
            className={`vehicle-week__cell ${d === today ? "vehicle-week__cell--today" : ""} ${i > 4 ? "vehicle-week__cell--weekend" : ""}`}
            style={{ gridColumn: i + 2 }}
            disabled={d < today || !weekLoaded}
            aria-label={`Reservar ${vehicle.name}, ${dayLabel(d, today)}`}
            onClick={() => openBooking(vehicle.id, d)}
          >
            {i > 4 ? "+" : "+ Reservar"}
          </button>
        ))}
        {placed.map(({ booking, lane, first, last, continuesBefore, continuesAfter }) => {
          const oneDay = dayOf(booking.startLocal) === lastDay(booking);
          return (
            <button
              key={booking.id}
              type="button"
              className={[
                "vehicle-booking",
                bookingClass(booking),
                continuesBefore ? "vehicle-booking--before" : "",
                continuesAfter ? "vehicle-booking--after" : "",
              ].join(" ")}
              style={{ gridRow: lane + 1, gridColumn: `${first + 2} / ${last + 3}` }}
              title={`${driver(booking)} · ${periodLabel(booking, today)} · ${booking.destination}`}
              onClick={() => openDetails(booking)}
            >
              <b>{booking.driver_name}</b>
              <span className="vehicle-booking__place">
                <span className="vehicle-booking__time">
                  {oneDay
                    ? `${timeOf(booking.startLocal)}–${timeOf(booking.endLocal)}`
                    : `até ${dayLabel(dayOf(booking.endLocal), today)} ${timeOf(booking.endLocal)}`}
                </span>{" "}
                {booking.destination}
              </span>
            </button>
          );
        })}
      </div>
    );
  }

  function renderDay(vehicle: Vehicle) {
    const own = bookings.filter((b) => b.vehicle_id === vehicle.id && dayOf(b.startLocal) <= day && lastDay(b) >= day);
    return (
      <section key={vehicle.id} className="vehicle-day__vehicle">
        <h3>
          <span>
            {vehicle.name}
            {weekLoaded && own.length === 0 && <span className="muted"> · livre</span>}
          </span>
          {day >= today && (
            <button type="button" className="btn btn--sm" aria-label={`Reservar ${vehicle.name}`} onClick={() => openBooking(vehicle.id, day)}>
              Reservar
            </button>
          )}
        </h3>
        {own.map((booking) => (
          <button key={booking.id} type="button" className={`vehicle-booking ${bookingClass(booking)}`} onClick={() => openDetails(booking)}>
            <b>{driver(booking)} · {periodLabel(booking, today)}</b>
            <span className="vehicle-booking__place">{booking.destination}</span>
          </button>
        ))}
      </section>
    );
  }

  function renderDialog() {
    if (!dialog) return null;
    const close = () => setDialog(null);
    if (dialog.kind === "booking") {
      return <VehicleBookingForm draft={dialog.draft} vehicles={vehicles} bookings={known} today={today} sampleData={sampleData} onClose={close} onSaved={onBooked} />;
    }
    const vehicle = vehicleOf(dialog.booking);
    if (!vehicle) return null;
    if (dialog.kind === "finish") {
      return <VehicleFinishForm booking={dialog.booking} vehicle={vehicle} officeLocation={officeLocation} onClose={close} onSaved={onFinished} />;
    }
    const { booking } = dialog;
    const edit = () =>
      setDialog({
        kind: "booking",
        draft: { mode: "edit", vehicleId: booking.vehicle_id, startLocal: booking.startLocal, endLocal: booking.endLocal, booking },
      });
    const startsToday = dayOf(booking.startLocal) <= today;
    return (
      <Modal
        title={vehicle.name}
        onClose={close}
        footer={
          !booking.is_mine || booking.status === "terminada" ? (
            <button type="button" className="btn" onClick={close}>Fechar</button>
          ) : booking.status === "reservada" ? (
            <>
              <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void release(booking)}>Libertar viatura</button>
              <button type="button" className={`btn ${startsToday ? "" : "btn--primary"}`} onClick={edit}>Alterar</button>
              {startsToday && (
                <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void start(booking)}>Iniciar viagem</button>
              )}
            </>
          ) : (
            <>
              <button type="button" className="btn" onClick={edit}>Prolongar ou alterar</button>
              <button type="button" className="btn btn--primary" onClick={() => setDialog({ kind: "finish", booking })}>Terminar viagem</button>
            </>
          )
        }
      >
        <dl className="kv">
          <dt>Quem</dt>
          <dd>{driver(booking)}</dd>
          <dt>Quando</dt>
          <dd>{fullPeriodLabel(booking, today)}</dd>
          <dt>Destino</dt>
          <dd>{booking.destination}</dd>
          <dt>Estado</dt>
          <dd>{STATUS_LABEL[booking.status]}</dd>
        </dl>
      </Modal>
    );
  }

  const firstFree = vehicles.find((v) => vehicleState(v, now) === "free") ?? vehicles[0];

  return (
    <>
      <PageHeader
        title="Viaturas (beta)"
        subtitle="Quem tem cada carro e quando está livre"
        actions={
          firstFree && (
            <button type="button" className="btn btn--primary" onClick={() => openBooking(firstFree.id, day > today ? day : addDaysIso(today, 1))}>
              <Icon name="plus" size={18} /> Reservar
            </button>
          )
        }
      />
      {sampleData && (
        <div className="vehicle-notice">
          <Alert tone="danger" title="Página em teste, com dados de exemplo" action={<VehicleAlarm />}>
            Experimenta à vontade: as reservas feitas aqui não contam e apagam-se todos os dias. Para usar um carro,
            continua a reservar no SolCAR, no Telegram.
          </Alert>
        </div>
      )}
      {error && (
        <div className="vehicle-notice">
          <Alert
            tone="warning"
            title="Isto pode estar desatualizado."
            action={<button type="button" className="btn btn--sm" onClick={() => void load()}>Tentar novamente</button>}
          >
            {error}
          </Alert>
        </div>
      )}
      <div className="vehicle-cards">{vehicles.map(renderCard)}</div>
      <section className="card vehicle-calendar" aria-labelledby="vehicle-week-title" aria-busy={!weekLoaded}>
        <div className="vehicle-calendar__bar">
          <h2 id="vehicle-week-title" aria-live="polite">{weekTitle(days)}</h2>
          <button type="button" className="btn" onClick={() => setDay(today)}>Hoje</button>
          <button type="button" className="btn btn--icon" aria-label="Semana anterior" onClick={() => setDay(addDaysIso(day, -7))}>
            <Icon name="chevronLeft" size={18} />
          </button>
          <button type="button" className="btn btn--icon" aria-label="Semana seguinte" onClick={() => setDay(addDaysIso(day, 7))}>
            <Icon name="chevronRight" size={18} />
          </button>
        </div>
        <div className="vehicle-week">
          <div className="vehicle-week__row">
            <div />
            {days.map((d) => (
              <div key={d} className={`vehicle-week__dow ${d === today ? "vehicle-week__dow--today" : ""}`}>
                {weekdayShortPt(d)}
                <b>{Number(d.slice(8, 10))}</b>
              </div>
            ))}
          </div>
          {vehicles.map(renderRow)}
        </div>
        <div className="vehicle-day">
          <div className="vehicle-day__picker" role="group" aria-label="Escolher o dia">
            {days.map((d) => (
              <button key={d} type="button" aria-pressed={d === day} className={d === today ? "is-today" : ""} onClick={() => setDay(d)}>
                {weekdayShortPt(d)}
                <b>{Number(d.slice(8, 10))}</b>
              </button>
            ))}
          </div>
          {vehicles.map(renderDay)}
        </div>
      </section>
      {renderDialog()}
    </>
  );
}

function maxDay(a: string, b: string): string {
  return a > b ? a : b;
}
