import { afterEach, describe, expect, it, vi } from "vitest";
import { createFocusStore } from "../adapters/focus-store.js";
import { ThreadRuntime } from "./thread.js";

afterEach(() => vi.restoreAllMocks());

const ISO = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/;

function setup(stallTimeoutMs = 0, { abortEnds = true } = {}) {
  const queue: unknown[][] = [];
  let wake: (() => void) | undefined;
  const push = (b: unknown[]) => {
    queue.push(b);
    wake?.();
  };
  let done: ((status: "ok" | "failed") => void) | undefined;
  let aborts = 0;
  let run = 0;
  const end = (status: string, reason?: string) =>
    push([
      { type: "run_end", inputs: [run] },
      { type: "submission", record: { type: "input", status, id: run, ...(reason ? { reason } : {}) } },
    ]);
  const conv = {
    id: "1",
    async abort() {
      aborts++;
      if (abortEnds) end("unanswered", "aborted");
    },
    async compact() {
      return { done: new Promise<{ status: "ok" | "failed" }>((r) => (done = (status) => r({ status }))) };
    },
    async watch() {
      return {
        snapshot: { type: "snapshot", entries: [], tools: [], nestedTools: [], compactions: [], inbox: [], agent: {}, usage: { models: {}, tools: {} } },
        batches: (async function* () {
          while (true) {
            const b = queue.shift();
            if (b) yield b;
            else await new Promise<void>((r) => (wake = r));
          }
        })(),
        stop: async () => {},
      };
    },
  };
  const host = { name: "w", focus: createFocusStore(undefined), settleMs: 500, closing: () => false, emitWolf() {}, onError() {}, stallTimeoutMs };
  const rt = new ThreadRuntime({ id: "w/home", wolf: "w", kind: "home", title: "Home" }, conv as never, host as never);
  const start = () => {
    run++;
    push([{ type: "submission", record: { type: "input", status: "placed", id: run } }, { type: "run_start", inputs: [run] }, { type: "turn_start" }]);
  };
  const resync = (input: number) => push([{ type: "snapshot", entries: [], run: { inputs: [input] }, tools: [], compactions: [], inbox: [] }]);
  return { rt, start, end, resync, aborts: () => aborts, finishCompaction: (status: "ok" | "failed" = "ok") => done?.(status) };
}
const status = (rt: ThreadRuntime, s: string) => vi.waitFor(() => expect(rt.threadSummary().status).toBe(s));

describe("thread summary times", () => {
  it("carries compactingSince only while the context compacts", async () => {
    const f = setup();
    await f.rt.attach();
    await f.rt.compact(undefined, () => {});
    expect(f.rt.threadSummary().compactingSince).toMatch(ISO);
    f.finishCompaction();
    await vi.waitFor(() => expect(f.rt.threadSummary().compactingSince).toBeUndefined());
  });

  it("drops compactingSince after a compaction that fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const f = setup();
    await f.rt.attach();
    await f.rt.compact(undefined, () => {});
    f.finishCompaction("failed");
    await vi.waitFor(() => expect(f.rt.threadSummary().compactingSince).toBeUndefined());
  });

  it("has no erroredAt when a turn the watchdog called stalled still finishes normally", async () => {
    const f = setup(20, { abortEnds: false });
    await f.rt.attach();
    f.start();
    await vi.waitFor(() => expect(f.aborts()).toBeGreaterThan(0));
    f.end("done");
    await status(f.rt, "idle");
    expect(f.rt.threadSummary().erroredAt).toBeUndefined();
  });

  it("drops the old erroredAt when a resync finds a newer turn", async () => {
    const f = setup();
    await f.rt.attach();
    f.start();
    await status(f.rt, "busy");
    f.end("unanswered", "error");
    await status(f.rt, "idle");
    f.resync(7);
    await status(f.rt, "busy");
    expect(f.rt.threadSummary().erroredAt).toBeUndefined();
  });

  it("carries erroredAt after a turn that ends in error, and drops it when the next turn starts", async () => {
    const f = setup();
    await f.rt.attach();
    f.start();
    await status(f.rt, "busy");
    f.end("unanswered", "error");
    await status(f.rt, "idle");
    expect(f.rt.threadSummary().erroredAt).toMatch(ISO);
    f.start();
    await status(f.rt, "busy");
    expect(f.rt.threadSummary().erroredAt).toBeUndefined();
  });

  it("carries erroredAt after the stall watchdog aborts a turn, and not after an owner stop or steer", async () => {
    const stalled = setup(20);
    await stalled.rt.attach();
    stalled.start();
    await vi.waitFor(() => expect(stalled.rt.threadSummary().erroredAt).toMatch(ISO));
    const stopped = setup();
    await stopped.rt.attach();
    stopped.start();
    await status(stopped.rt, "busy");
    await stopped.rt.abort({ fromOwner: true });
    expect(stopped.rt.threadSummary().erroredAt).toBeUndefined();
    // An owner steer cuts the turn from inside the engine: it ends "aborted" with no stall before it.
    stopped.start();
    await status(stopped.rt, "busy");
    stopped.end("unanswered", "aborted");
    await status(stopped.rt, "idle");
    expect(stopped.rt.threadSummary().erroredAt).toBeUndefined();
  });

  it("carries quietSince after 10 minutes of a turn without any event, not counting time the clock did not run", async () => {
    let awake = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => awake);
    const f = setup();
    await f.rt.attach();
    f.start();
    await status(f.rt, "busy");
    awake = 9 * 60_000;
    expect(f.rt.threadSummary().quietSince).toBeUndefined();
    awake = 11 * 60_000;
    expect(Date.now() - Date.parse(f.rt.threadSummary().quietSince!)).toBeGreaterThanOrEqual(11 * 60_000);
    f.end("unanswered", "aborted");
    await status(f.rt, "idle");
    expect(f.rt.threadSummary().quietSince).toBeUndefined();
  });
});
