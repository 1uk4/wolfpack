import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoadPoint, MachineLoad } from "@wolfpack/protocol";
import { createLiveLoad, type LiveLoadDeps } from "./live-load.js";

const load = (n: number): MachineLoad => ({ cores: 2, cpuPct: n, memPct: 1, memUsedMb: 1, memTotalMb: 2 });

beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
afterEach(() => vi.useRealTimers());

function recorder(over: Partial<LiveLoadDeps> = {}) {
  const sent: number[] = [];
  const histories: LoadPoint[][] = [];
  let n = 0;
  const l = createLiveLoad({
    sample: async () => load(++n),
    sampleLight: async (mem) => ({ cpuPct: ++n, ...(mem ? { memPct: 7 } : {}) }),
    send: (x) => sent.push(x.cpuPct),
    sendHistory: (p) => histories.push(p),
    clock: Date.now,
    ...over,
  });
  l.start();
  return { l, sent, histories };
}

describe("load recorder", () => {
  it("records while unwatched, sends the history once when a watch starts, then each reading until off", async () => {
    const { l, sent, histories } = recorder();
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toEqual([]);
    l.on();
    l.on();
    expect(histories).toEqual([
      [
        { at: 1_000_000, cpuPct: 1, memPct: 7 },
        { at: 1_001_000, cpuPct: 2, memPct: 7 },
        { at: 1_002_000, cpuPct: 3, memPct: 7 },
      ],
    ]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toEqual([4, 5]);
    l.off();
    await vi.advanceTimersByTimeAsync(3000);
    expect(sent).toEqual([4, 5]);
    l.stop();
  });

  it("keeps the last 180 readings", async () => {
    const { l, histories } = recorder();
    await vi.advanceTimersByTimeAsync(400_000);
    l.on();
    l.stop();
    expect(histories[0]).toHaveLength(180);
    expect(histories[0]!.at(-1)!.at).toBe(1_400_000);
  });

  it("unwatched, reads memory only every memoryEveryMs and leaves the other points without it", async () => {
    const { l, histories } = recorder({ memoryEveryMs: 10_000 });
    await vi.advanceTimersByTimeAsync(20_000);
    l.on();
    l.stop();
    expect(histories[0]!.filter((p) => p.memPct !== undefined).map((p) => p.at)).toEqual([1_000_000, 1_010_000, 1_020_000]);
    expect(histories[0]).toHaveLength(21);
  });

  it("keeps to whole seconds when a sample is slow, and never overlaps", async () => {
    let active = 0;
    let max = 0;
    const { l, histories } = recorder({
      sampleLight: async () => {
        max = Math.max(max, ++active);
        await new Promise((r) => setTimeout(r, 1500));
        active--;
        return { cpuPct: 1 };
      },
    });
    await vi.advanceTimersByTimeAsync(7600);
    l.on();
    l.stop();
    expect(max).toBe(1);
    expect(histories[0]!.map((p) => p.at - 1_000_000)).toEqual([0, 2000, 4000, 6000]);
  });

  it("takes one reading per slot when a timer fires a little early", async () => {
    const { l, histories } = recorder({ clock: () => (Date.now() === 1_000_000 ? 1_000_000 : Date.now() - 1) });
    await vi.advanceTimersByTimeAsync(3500);
    l.on();
    l.stop();
    expect(histories[0]!.map((p) => Math.round((p.at - 1_000_000) / 1000))).toEqual([0, 1, 2, 3]);
  });

  it("leaves a gap for a failed sample and carries on", async () => {
    let n = 0;
    const { l, histories } = recorder({
      sampleLight: async () => {
        if (++n === 2) throw new Error("no reading");
        return { cpuPct: n };
      },
    });
    await vi.advanceTimersByTimeAsync(2000);
    l.on();
    l.stop();
    expect(histories[0]!.map((p) => p.at - 1_000_000)).toEqual([0, 2000]);
  });

  it("stops sending when the watch is not refreshed", async () => {
    const { l, sent } = recorder({ deadmanMs: 5000 });
    l.on();
    await vi.advanceTimersByTimeAsync(4000);
    l.on();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sent).toHaveLength(8);
    l.stop();
  });
});
