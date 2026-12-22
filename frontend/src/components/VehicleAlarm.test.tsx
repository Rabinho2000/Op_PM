import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import VehicleAlarm from "./VehicleAlarm";

const contexts: FakeAudio[] = [];

class FakeAudio {
  currentTime = 0;
  state = "suspended";
  destination = {};
  resume = vi.fn(async () => { this.state = "running"; });
  suspend = vi.fn(async () => { this.state = "suspended"; });
  close = vi.fn(async () => { this.state = "closed"; });
  constructor() { contexts.push(this); }
  private node() {
    const param = () => ({ value: 0, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() });
    return { gain: param(), frequency: param(), type: "", start: vi.fn(), connect: vi.fn((target: unknown) => target) };
  }
  createGain = () => this.node();
  createOscillator = () => this.node();
  createBiquadFilter = () => this.node();
}

beforeEach(() => vi.stubGlobal("AudioContext", FakeAudio));

afterEach(() => {
  cleanup();
  contexts.length = 0;
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe("VehicleAlarm", () => {
  it("começa a piscar e a tocar, e insiste no som ao primeiro clique", () => {
    render(<VehicleAlarm />);
    expect(screen.getByTestId("vehicle-alarm")).toBeInTheDocument();
    expect(contexts).toHaveLength(1);
    fireEvent.pointerDown(window);
    expect(contexts[0].resume).toHaveBeenCalledTimes(2);
  });

  it("o botão pára tudo, não recomeça ao voltar à página e volta a ligar a pedido", () => {
    const view = render(<VehicleAlarm />);
    fireEvent.click(screen.getByRole("button", { name: "Parar alarme" }));
    expect(screen.queryByTestId("vehicle-alarm")).not.toBeInTheDocument();
    expect(contexts[0].close).toHaveBeenCalled();
    view.unmount();

    render(<VehicleAlarm />);
    expect(contexts).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Ligar alarme" }));
    expect(contexts).toHaveLength(2);
  });

  it("cala-se ao sair da página", () => {
    render(<VehicleAlarm />).unmount();
    expect(contexts[0].close).toHaveBeenCalled();
    fireEvent.pointerDown(window);
    expect(contexts[0].resume).toHaveBeenCalledTimes(1);
  });

  it("sem suporte de áudio, pisca na mesma", () => {
    vi.stubGlobal("AudioContext", undefined);
    render(<VehicleAlarm />);
    expect(screen.getByTestId("vehicle-alarm")).toBeInTheDocument();
  });
});
