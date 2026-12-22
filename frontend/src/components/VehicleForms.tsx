// Formulários da página Viaturas: reservar/alterar/usar agora e terminar viagem.
import { FormEvent, useEffect, useRef, useState } from "react";
import {
  createVehicleBooking,
  errorMessage,
  finishVehicleTrip,
  updateVehicleBooking,
  Vehicle,
  VehicleBooking,
} from "../api/client";
import { lisbonWallClockToIso } from "../utils/dates";
import { dayOf, findClash, fullPeriodLabel, LocalBooking, timeOf } from "../utils/vehicles";
import { Alert, Modal } from "./ui";

const HALF_HOURS = Array.from({ length: 36 }, (_, i) => {
  const minutes = 6 * 60 + i * 30;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
});

function TimeSelect({ value, onChange, label, disabled }: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  disabled?: boolean;
}) {
  const options = HALF_HOURS.includes(value) ? HALF_HOURS : [...HALF_HOURS, value].sort();
  return (
    <select className="select" aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {options.map((time) => (
        <option key={time}>{time}</option>
      ))}
    </select>
  );
}

export interface BookingDraft {
  /** `now`: levar já; `edit`: alterar `booking`. */
  mode: "new" | "now" | "edit";
  vehicleId: string;
  startLocal: string;
  endLocal: string;
  booking?: LocalBooking;
}

export function VehicleBookingForm({ draft, vehicles, bookings, today, sampleData, onClose, onSaved }: {
  draft: BookingDraft;
  vehicles: Vehicle[];
  bookings: LocalBooking[];
  today: string;
  sampleData: boolean;
  onClose: () => void;
  onSaved: (saved: VehicleBooking, mode: BookingDraft["mode"]) => void;
}) {
  const { mode, booking } = draft;
  const onTheRoad = booking?.status === "em_viagem";
  const [vehicleId, setVehicleId] = useState(draft.vehicleId);
  const [start, setStart] = useState(draft.startLocal);
  const [end, setEnd] = useState(draft.endLocal);
  const [destination, setDestination] = useState(booking?.destination ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const vehicleName = vehicles.find((v) => v.id === vehicleId)?.name ?? "Viatura";
  const datesMissing = !dayOf(start) || !dayOf(end);
  const clash = findClash(bookings, { vehicleId, startLocal: start, endLocal: end, skipId: booking?.id });
  // Aviso imediato com o que já está no ecrã; quem decide é sempre o servidor.
  const problem = datesMissing
    ? "Escolhe as datas."
    : end <= start
      ? "A entrega tem de ser depois do levantamento."
      : clash
        ? `${vehicleName}: já está com ${clash.driver_name}: ${fullPeriodLabel(clash, today)}.`
        : null;

  function change(update: () => void) {
    setError(null);
    update();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (problem || saving) return;
    if (!destination.trim()) {
      setError("Falta o destino.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const unchangedStart = booking && start === booking.startLocal;
      const body = {
        vehicle_id: vehicleId,
        start_at: mode === "now" ? null : unchangedStart ? booking.start_at : lisbonWallClockToIso(start),
        end_at: booking && end === booking.endLocal ? booking.end_at : lisbonWallClockToIso(end),
        destination: destination.trim(),
      };
      onSaved(booking ? await updateVehicleBooking(booking.id, body) : await createVehicleBooking(body), mode);
    } catch (cause) {
      setError(errorMessage(cause, "Não foi possível guardar a reserva."));
      setSaving(false);
    }
  }

  const title = mode === "edit" ? "Alterar reserva" : mode === "now" ? `Usar agora: ${vehicleName}` : "Reservar viatura";
  const action = mode === "edit" ? "Guardar" : mode === "now" ? "Iniciar viagem" : "Reservar";

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <button type="submit" form="vehicle-booking" className="btn btn--primary" disabled={saving || problem !== null}>
            {saving ? "A guardar…" : action}
          </button>
        </>
      }
    >
      <form id="vehicle-booking" className="vehicle-form" onSubmit={submit} noValidate>
        {mode !== "now" && (
          <>
            <div className="field">
              <label htmlFor="vb-vehicle">Viatura</label>
              <select id="vb-vehicle" className="select" value={vehicleId} disabled={onTheRoad} onChange={(e) => change(() => setVehicleId(e.target.value))}>
                {vehicles.map((v) => (
                  <option key={v.id} value={v.id}>{`${v.name} · ${v.plate}`}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="vb-start">Levantar</label>
              <div className="vehicle-form__when">
                <input
                  id="vb-start" className="input" type="date" min={today} disabled={onTheRoad} value={dayOf(start)}
                  onChange={(e) => change(() => {
                    const day = e.target.value;
                    setStart(`${day}T${timeOf(start)}`);
                    if (day && dayOf(end) < day) setEnd(`${day}T${timeOf(end)}`);
                  })}
                />
                <TimeSelect label="Hora de levantar" value={timeOf(start)} disabled={onTheRoad} onChange={(time) => change(() => setStart(`${dayOf(start)}T${time}`))} />
              </div>
            </div>
          </>
        )}
        <div className="field">
          <label htmlFor="vb-end">Entregar</label>
          <div className="vehicle-form__when">
            <input id="vb-end" className="input" type="date" min={dayOf(start) || today} value={dayOf(end)} onChange={(e) => change(() => setEnd(`${e.target.value}T${timeOf(end)}`))} />
            <TimeSelect label="Hora de entregar" value={timeOf(end)} onChange={(time) => change(() => setEnd(`${dayOf(end)}T${time}`))} />
          </div>
        </div>
        <div className="field">
          <label htmlFor="vb-destination">Destino</label>
          <input id="vb-destination" className="input" autoComplete="off" maxLength={200} placeholder="Ex.: Famalicão" value={destination} onChange={(e) => change(() => setDestination(e.target.value))} />
        </div>
        {sampleData && <p className="small muted vehicle-form__beta">Em teste: isto não reserva o carro a sério.</p>}
        {(error ?? problem) && <Alert tone="danger">{error ?? problem}</Alert>}
      </form>
    </Modal>
  );
}

export function VehicleFinishForm({ booking, vehicle, officeLocation, onClose, onSaved }: {
  /** Já terminada = corrigir o que ficou registado. */
  booking: VehicleBooking;
  vehicle: Vehicle;
  officeLocation: string;
  onClose: () => void;
  onSaved: (booking: VehicleBooking) => void;
}) {
  const correcting = booking.status === "terminada";
  const [atOffice, setAtOffice] = useState(!correcting || vehicle.location === officeLocation);
  const [location, setLocation] = useState(correcting && vehicle.location !== officeLocation ? vehicle.location : "");
  const [range, setRange] = useState(correcting && vehicle.range_km !== null ? String(vehicle.range_km) : "");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const rangeRef = useRef<HTMLInputElement>(null);

  // O escritório já vem escolhido: na maioria das vezes só falta a autonomia.
  useEffect(() => rangeRef.current?.focus(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const place = atOffice ? officeLocation : location.trim();
    if (!place) {
      setError("Escreve onde ficou o carro.");
      return;
    }
    if (!/^\d{1,4}$/.test(range.trim()) || Number(range) > 2000) {
      setError("Escreve a autonomia em km, só com números.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      onSaved(await finishVehicleTrip(booking.id, { location: place, range_km: Number(range), note: note.trim() }));
    } catch (cause) {
      setError(errorMessage(cause, "Não foi possível terminar a viagem."));
      setSaving(false);
    }
  }

  return (
    <Modal
      title={`${correcting ? "Corrigir viagem" : "Terminar viagem"}: ${vehicle.name}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <button type="submit" form="vehicle-finish" className="btn btn--primary" disabled={saving}>
            {saving ? "A guardar…" : correcting ? "Guardar" : "Terminar viagem"}
          </button>
        </>
      }
    >
      <form id="vehicle-finish" className="vehicle-form" onSubmit={submit} noValidate>
        <fieldset className="vehicle-form__place">
          <legend>Onde ficou o carro?</legend>
          <label><input type="radio" name="place" checked={atOffice} onChange={() => setAtOffice(true)} />{officeLocation}</label>
          <label><input type="radio" name="place" checked={!atOffice} onChange={() => setAtOffice(false)} />Noutro sítio</label>
        </fieldset>
        {!atOffice && (
          <div className="field">
            <label htmlFor="vf-location">Rua e número</label>
            <input id="vf-location" className="input" autoComplete="off" maxLength={200} placeholder="Ex.: Rua X, em frente ao n.º 20" value={location} onChange={(e) => setLocation(e.target.value)} />
          </div>
        )}
        <div className="field">
          <label htmlFor="vf-range">Autonomia no painel (km)</label>
          <input id="vf-range" ref={rangeRef} className="input" inputMode="numeric" autoComplete="off" maxLength={4} placeholder="Ex.: 230" value={range} onChange={(e) => setRange(e.target.value)} />
        </div>
        <details className="vehicle-form__note">
          <summary>Juntar uma observação</summary>
          <textarea className="textarea" aria-label="Observação" rows={2} maxLength={1000} placeholder="Limpeza, danos, avisos no painel" value={note} onChange={(e) => setNote(e.target.value)} />
        </details>
        {error && <Alert tone="danger">{error}</Alert>}
      </form>
    </Modal>
  );
}
