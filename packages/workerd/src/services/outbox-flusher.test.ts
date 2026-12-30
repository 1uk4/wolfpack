import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Outbox } from "./outbox.js";
import { createOutboxFlusher } from "./outbox-flusher.js";

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const box = () => {
  const d = mkdtempSync(join(tmpdir(), "flusher-"));
  dirs.push(d);
  const o = new Outbox(d);
  o.enqueue({ type: "work", wolf: "w", method: "PATCH", path: "/v1/work/x", body: { note: "n" }, ifMatch: "abcd1234.1" });
  return o;
};

describe("outbox flusher", () => {
  it("sends at start, never overlaps a slow pass, logs a block once, and sends nothing after stop", async () => {
    vi.useFakeTimers();
    const outbox = box();
    const logs: string[] = [];
    let calls = 0;
    let release: (() => void) | undefined;
    const send = async () => {
      calls++;
      await new Promise<void>((r) => (release = r));
      throw new Error("offline");
    };
    const f = createOutboxFlusher({ outbox, send, log: (l) => logs.push(l), intervalMs: 1000 });
    f.start();
    await vi.advanceTimersByTimeAsync(5000); // the first pass is still waiting: no second pass starts
    expect(calls).toBe(1);
    release!();
    await vi.advanceTimersByTimeAsync(0);
    expect(logs.filter((l) => l.includes("blocked on"))).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000); // later passes (backed off or not) report the same status: no new line
    expect(logs.filter((l) => l.includes("blocked on"))).toHaveLength(1);
    const stopped = f.stop();
    release?.();
    await vi.advanceTimersByTimeAsync(0);
    await stopped;
    const before = calls;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(calls).toBe(before);
  });

  it("stop() resolves when the pass in flight rejects", async () => {
    let sending!: () => void;
    const inFlight = new Promise<void>((r) => (sending = r));
    let release!: () => void;
    const send = async () => {
      sending();
      await new Promise<void>((r) => (release = r));
      throw new Error("offline");
    };
    const log = () => {
      throw new Error("log broke");
    };
    const f = createOutboxFlusher({ outbox: box(), send, log });
    f.start();
    await inFlight;
    const stopped = f.stop();
    release();
    await expect(stopped).resolves.toBeUndefined();
  });

  it("keeps flushing after a pass rejects", async () => {
    vi.useFakeTimers();
    let logged = 0;
    const log = () => {
      logged++;
      throw new Error("log broke");
    };
    const send = async () => {
      throw new Error("offline");
    };
    const f = createOutboxFlusher({ outbox: box(), send, log, intervalMs: 1000 });
    f.start();
    await vi.advanceTimersByTimeAsync(0);
    const first = logged;
    await vi.advanceTimersByTimeAsync(3000);
    expect(logged).toBeGreaterThan(first);
    await f.stop();
  });
});
