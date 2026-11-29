import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";

const api = vi.hoisted(() => ({
  putPvLayoutStorage: vi.fn(),
  putPvLayoutRecord: vi.fn(),
  deletePvLayoutRecord: vi.fn(),
}));
vi.mock("./api", async () => {
  const actual = await vi.importActual<typeof import("./api")>("./api");
  return { ...actual, ...api };
});

import type { PvLayoutRecord } from "./api";
import { PvLayoutSaver, SaveStatus } from "./saver";

const IMG = "data:image/jpeg;base64,AAAA";
const rec = (changes: Partial<PvLayoutRecord> = {}): PvLayoutRecord => ({
  id: "p1", name: "Cobertura", updated: 1, state: "{}", img: IMG, thumb: null, mods: 10, kwp: 5.8, ...changes,
});

describe("gravação do Layout FV na obra", () => {
  let statuses: SaveStatus[];
  beforeEach(() => {
    vi.useFakeTimers();
    statuses = [];
    Object.values(api).forEach((fn) => fn.mockReset().mockResolvedValue(undefined));
  });
  afterEach(() => vi.useRealTimers());

  it("junta as alterações seguidas numa só gravação", async () => {
    const saver = new PvLayoutSaver("obra", [], (s) => statuses.push(s));
    saver.setStorage({ "solcor-fv-state-v2": "a" });
    saver.putRecord(rec({ mods: 1 }));
    saver.putRecord(rec({ mods: 2 }));
    expect(api.putPvLayoutRecord).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1600);
    expect(api.putPvLayoutStorage).toHaveBeenCalledWith("obra", { "solcor-fv-state-v2": "a" });
    expect(api.putPvLayoutRecord).toHaveBeenCalledTimes(1);
    expect(api.putPvLayoutRecord).toHaveBeenCalledWith("obra", rec({ mods: 2 }), false);
    expect(statuses[statuses.length - 1]?.kind).toBe("saved");
  });

  it("só reenvia a imagem de fundo quando muda", async () => {
    const saver = new PvLayoutSaver("obra", [rec()], () => undefined);
    saver.putRecord(rec({ mods: 3 }));
    await saver.flush();
    expect(api.putPvLayoutRecord).toHaveBeenLastCalledWith("obra", rec({ mods: 3 }), true);
    saver.putRecord(rec({ img: "data:image/jpeg;base64,BBBB" }));
    await saver.flush();
    expect(api.putPvLayoutRecord).toHaveBeenLastCalledWith("obra", rec({ img: "data:image/jpeg;base64,BBBB" }), false);
  });

  it("apagar um layout cancela a gravação pendente dele", async () => {
    const saver = new PvLayoutSaver("obra", [], () => undefined);
    saver.putRecord(rec());
    saver.deleteRecord("p1");
    await saver.flush();
    expect(api.putPvLayoutRecord).not.toHaveBeenCalled();
    expect(api.deletePvLayoutRecord).toHaveBeenCalledWith("obra", "p1");
  });

  it("sem rede tenta outra vez; sem permissão desiste e avisa", async () => {
    const saver = new PvLayoutSaver("obra", [], (s) => statuses.push(s));
    api.putPvLayoutRecord.mockRejectedValueOnce(new TypeError("offline"));
    saver.putRecord(rec());
    await saver.flush();
    expect(statuses[statuses.length - 1]).toEqual({ kind: "error", message: "Sem ligação ao servidor." });
    await vi.advanceTimersByTimeAsync(15_100);
    expect(api.putPvLayoutRecord).toHaveBeenCalledTimes(2);
    expect(statuses[statuses.length - 1]?.kind).toBe("saved");

    api.putPvLayoutRecord.mockRejectedValueOnce(new ApiError(403, "Sem permissão para alterar o layout desta obra."));
    saver.putRecord(rec({ mods: 9 }));
    await saver.flush();
    expect(statuses[statuses.length - 1]).toEqual({ kind: "error", message: "Sem permissão para alterar o layout desta obra." });
    expect(saver.hasPending()).toBe(false);
  });
});
