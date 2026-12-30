import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StallWatchdog, type StallView } from "./stall-watchdog.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const MIN = 60_000;

function rig() {
  const state = {
    compacting: false,
    stops: 0,
    running: { turnId: "turn-1" } as { turnId: string } | null,
    last: Date.now(),
  };
  const abort = vi.fn(async () => void (state.running = null));
  const resume = vi.fn(async () => ({ disposition: "started" }));
  const view: StallView = {
    threadId: "w/home",
    host: { closing: () => false, onError() {}, emitWolf() {} } as never,
    running: () => state.running,
    lastActivity: () => state.last,
    toolsInFlight: () => new Set(),
    toolStarts: () => new Map(),
    longToolReported: () => new Map(),
    queuedNote: () => "",
    compacting: () => state.compacting,
    stops: () => state.stops,
    resume,
    holdQueued: () => () => {},
    emit() {},
    abort,
  };
  const dog = new StallWatchdog(view);
  dog.arm();
  return { state, abort, resume, dog };
}

describe("stall watchdog", () => {
  it("ends a compaction that is still silent after ten minutes", async () => {
    const { state, abort } = rig();
    state.compacting = true;
    await vi.advanceTimersByTimeAsync(9 * MIN);
    expect(abort).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(MIN);
    expect(abort).toHaveBeenCalledOnce();
  });

  it("does not resume when the owner presses Stop while its abort is in flight", async () => {
    const { state, abort, resume } = rig();
    abort.mockImplementationOnce(async () => {
      state.stops++;
      state.running = null;
    });
    await vi.advanceTimersByTimeAsync(3 * MIN);
    expect(abort).toHaveBeenCalledOnce();
    expect(resume).not.toHaveBeenCalled();
  });
});
