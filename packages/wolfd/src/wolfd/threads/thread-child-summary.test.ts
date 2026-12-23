/** A child thread's summary comes from its stored record through its ThreadChild, so a direct read never lags the record, and a parent's closed reason closes a settled child. */
import { createFocusStore } from "../adapters/focus-store.js";
import { describe, expect, it } from "vitest";
import { ScriptedEngine } from "../testing/scripted-engine.js";
import { ThreadRuntime } from "./thread.js";
import { ThreadChild } from "./thread-child.js";

const base = {
  id: "w/sub-1",
  wolf: "w",
  kind: "subagent",
  title: "a",
  parentThreadId: "w/home",
  agent: "tester",
  state: "queued",
  startedAt: "2026-01-01T00:00:00.000Z",
  tokens: 0,
};
const make = (record: () => object, parentClosed: () => string | undefined) => {
  const env = { wolf: "w", set: { get: () => record(), positionOf: () => 2 }, parentClosed } as never;
  const host = {
    name: "w",
    focus: createFocusStore(undefined),
    settleMs: 10,
    closing: () => false,
    emitWolf() {},
    onError() {},
    stallTimeoutMs: 0,
    den: undefined,
    child: new ThreadChild("w/sub-1", env, undefined, () => {}),
  } as never;
  return new ThreadRuntime({ ...base, queuePosition: 2 } as never, new ScriptedEngine({ delayMs: 1 }), host);
};
const rec = (state: string, extra: object = {}) => ({
  id: "w/sub-1",
  name: "a",
  parentThreadId: "w/home",
  agent: "tester",
  state,
  startedAt: base.startedAt,
  tokens: 0,
  ...extra,
});

describe("ThreadRuntime.threadSummary for a child", () => {
  it("shows the fields of the stored record, not the summary the thread was built with", () => {
    let live: object = rec("queued", { queuedSeq: 1 });
    const rt = make(
      () => live,
      () => undefined,
    );
    expect(rt.threadSummary()).toMatchObject({ state: "queued", queuePosition: 2 });
    live = rec("done", { finishedAt: "2026-01-01T00:05:00.000Z", tokens: 7 });
    expect(JSON.parse(JSON.stringify(rt.threadSummary()))).toEqual({
      ...base,
      state: "done",
      finishedAt: "2026-01-01T00:05:00.000Z",
      tokens: 7,
      status: "idle",
    });
  });

  it("carries the closed flag when the parent is closed and the child has settled", () => {
    const rt = make(
      () => rec("done"),
      () => "Its feature has graduated.",
    );
    expect(rt.threadSummary()).toMatchObject({ closed: true, closedReason: "Its feature has graduated." });
  });
});
