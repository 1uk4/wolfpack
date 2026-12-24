import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MachineLoad } from "@wolfpack/protocol";
import { createLiveLoad } from "./live-load.js";

const load = (n: number): MachineLoad => ({ cores: 2, cpuPct: n, memPct: 1, memUsedMb: 1, memTotalMb: 2 });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("live load loop", () => {
  it("sends one frame per interval, a repeated on() starts no second loop, off stops it", async () => {
    let n = 0;
    const sent: number[] = [];
    const l = createLiveLoad({ sample: async () => load(++n), send: (x) => sent.push(x.cpuPct) });
    l.on();
    l.on();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([1]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(sent).toEqual([1, 2, 3, 4]);
    l.off();
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toHaveLength(4);
  });

  it("a slow sampler never overlaps", async () => {
    let active = 0;
    let max = 0;
    const l = createLiveLoad({
      sample: async () => {
        max = Math.max(max, ++active);
        await new Promise((r) => setTimeout(r, 2500));
        active--;
        return load(1);
      },
      send: () => {},
    });
    l.on();
    await vi.advanceTimersByTimeAsync(10_000);
    l.off();
    expect(max).toBe(1);
  });

  it("stops on its own when the watch is not refreshed, and a refresh extends it", async () => {
    const sent: number[] = [];
    const l = createLiveLoad({ sample: async () => load(1), send: (x) => sent.push(x.cpuPct), deadmanMs: 5000 });
    l.on();
    await vi.advanceTimersByTimeAsync(4000);
    l.on();
    await vi.advanceTimersByTimeAsync(4000);
    const before = sent.length;
    expect(before).toBeGreaterThan(6); // still running 8 s in
    await vi.advanceTimersByTimeAsync(5000);
    const after = sent.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toHaveLength(after);
    expect(after).toBeLessThan(before + 6);
  });

  it("skips frames the sampler could not produce", async () => {
    const sent: number[] = [];
    const l = createLiveLoad({ sample: async () => undefined, send: (x) => sent.push(x.cpuPct) });
    l.on();
    await vi.advanceTimersByTimeAsync(3000);
    l.off();
    expect(sent).toEqual([]);
  });
});
