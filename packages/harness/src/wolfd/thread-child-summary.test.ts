/** A child thread's summary comes from the thread: it reads the child fields through the host from the manager's record, so a direct read never lags the record. */
import { createFocusStore } from "./adapters/focus-store.js";
import { describe, expect, it } from "vitest";
import { ScriptedEngine } from "./testing/scripted-engine.js";
import { ThreadRuntime } from "./thread.js";

describe("ThreadRuntime.threadSummary for a child", () => {
  it("shows the child fields the host reads from the record, not the summary the thread was built with", async () => {
    const child = (state: string, extra: object) => ({ id: "w/sub-1", wolf: "w", kind: "subagent", title: "a", parentThreadId: "w/home", agent: "tester", state, startedAt: "2026-01-01T00:00:00.000Z", tokens: 0, ...extra });
    let live: object = child("queued", { queuePosition: 2 });
    const host = { name: "w", focus: createFocusStore(undefined), settleMs: 10, closing: () => false, emitWolf() {}, onError() {}, stallTimeoutMs: 0, den: undefined, childSummary: () => live } as never;
    const rt = new ThreadRuntime(child("queued", { queuePosition: 2 }) as never, new ScriptedEngine({ delayMs: 1 }), host);
    live = child("done", { finishedAt: "2026-01-01T00:05:00.000Z", tokens: 7, closed: true, closedReason: "Its feature has graduated." });
    expect(JSON.parse(JSON.stringify(rt.threadSummary()))).toEqual({ ...(live as object), status: "idle" });
  });

  it("carries the closed flag the host reads for the child", async () => {
    const summary = { id: "w/sub-1", wolf: "w", kind: "subagent", title: "a", parentThreadId: "w/home", agent: "tester", state: "done", startedAt: "2026-01-01T00:00:00.000Z", tokens: 0 };
    const host = { name: "w", focus: createFocusStore(undefined), settleMs: 10, closing: () => false, emitWolf() {}, onError() {}, stallTimeoutMs: 0, den: undefined, childClosed: () => ({ closed: true, closedReason: "Its feature has graduated." }) } as never;
    const rt = new ThreadRuntime(summary as never, new ScriptedEngine({ delayMs: 1 }), host);
    expect(rt.threadSummary()).toMatchObject({ closed: true, closedReason: "Its feature has graduated." });
  });
});
