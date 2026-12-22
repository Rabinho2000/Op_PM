// Alarme da versão beta das Viaturas: luzes de emergência e uma sirene sinistra,
// para ninguém confundir os dados de exemplo com reservas a sério.
import { useEffect, useState } from "react";
import Icon from "./Icon";

const STOPPED_KEY = "op_pm_vehicle_alarm_stopped";

function wasStopped(): boolean {
  try {
    return window.sessionStorage.getItem(STOPPED_KEY) === "1";
  } catch {
    return false;
  }
}

/** Sirene gerada no browser (sem ficheiros). Devolve a função que a desliga. */
function startSiren(): () => void {
  if (typeof window.AudioContext !== "function") return () => undefined;
  const audio = new AudioContext();
  const master = audio.createGain();
  // Entra devagar e fica a um volume moderado: há quem use auscultadores.
  master.gain.setValueAtTime(0, audio.currentTime);
  master.gain.linearRampToValueAtTime(0.14, audio.currentTime + 1.5);
  const filter = audio.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 1400;
  filter.connect(master).connect(audio.destination);

  const voice = (type: OscillatorType, frequency: number, level: number) => {
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = type;
    oscillator.frequency.value = frequency;
    gain.gain.value = level;
    oscillator.connect(gain);
    oscillator.start();
    return { oscillator, gain };
  };

  // Duas sirenes a um trítono de distância, a uivar para cima e para baixo...
  const wail = voice("sine", 0.22, 170);
  for (const frequency of [330, 467]) {
    const siren = voice("sawtooth", frequency, 0.35);
    wail.gain.connect(siren.oscillator.frequency);
    siren.gain.connect(filter);
  }
  // ...sobre um ronco grave ligeiramente desafinado.
  for (const frequency of [52, 55]) voice("square", frequency, 0.4).gain.connect(filter);

  // Os browsers só deixam tocar depois de um clique ou tecla; com a página escondida, cala-se.
  const update = () => {
    if (audio.state === "closed") return;
    void (document.visibilityState === "visible" ? audio.resume() : audio.suspend()).catch(() => undefined);
  };
  const events = ["pointerdown", "keydown"] as const;
  events.forEach((name) => window.addEventListener(name, update));
  document.addEventListener("visibilitychange", update);
  update();
  return () => {
    events.forEach((name) => window.removeEventListener(name, update));
    document.removeEventListener("visibilitychange", update);
    void audio.close();
  };
}

export default function VehicleAlarm() {
  const [active, setActive] = useState(() => !wasStopped());

  useEffect(() => (active ? startSiren() : undefined), [active]);

  function toggle() {
    try {
      window.sessionStorage.setItem(STOPPED_KEY, active ? "1" : "0");
    } catch {
      // Sem armazenamento, a escolha vale só até sair da página.
    }
    setActive(!active);
  }

  return (
    <>
      {active && <div className="vehicle-alarm" data-testid="vehicle-alarm" aria-hidden="true" />}
      <button type="button" className={`btn btn--sm ${active ? "btn--danger" : ""}`} onClick={toggle}>
        <Icon name={active ? "x" : "alert"} size={16} /> {active ? "Parar alarme" : "Ligar alarme"}
      </button>
    </>
  );
}
