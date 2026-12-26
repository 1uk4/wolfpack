/** A child thread reaches its ledger and reports token use through the host, which holds the one shared store. */
import { createFocusStore } from "../adapters/focus-store.js";
import { describe, expect, it } from "vitest";
import { ScriptedEngine } from "../testing/scripted-engine.js";
import { ThreadRuntime } from "./thread.js";
import { ChildLedger } from "../children/store/child-ledger.js";
import { ThreadChild } from "./thread-child.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const summary = (kind: string) => ({
  id: "w/sub-1",
  wolf: "w",
  kind,
  title: "a",
  parentThreadId: "w/home",
  agent: "tester",
  state: "running",
  startedAt: "2026-01-01T00:00:00.000Z",
  tokens: 0,
});
const env = { wolf: "w", set: { get: () => undefined }, parentClosed: () => undefined } as never;
const make = (kind: string, extra: object) => {
  const host = {
    name: "w",
    focus: createFocusStore(undefined),
    settleMs: 10,
    closing: () => false,
    emitWolf() {},
    onError() {},
    stallTimeoutMs: 0,
    den: undefined,
    ...extra,
  } as never;
  return new ThreadRuntime(summary(kind) as never, new ScriptedEngine({ delayMs: 1 }), host);
};

describe("ThreadRuntime ledger and usage for a child", () => {
  it("appends to the host's ledger under the child's id and reads it back", () => {
    const appended: unknown[][] = [];
    const rt = make("subagent", {
      child: new ThreadChild("w/sub-1", env, { append: (...a: unknown[]) => appended.push(a), read: (id: string) => [{ id: 1, text: id }] } as never, () => {}),
    });
    rt.appendLedger("parent", "child", "steer", "hi");
    expect(appended).toEqual([["w/sub-1", "parent", "child", "steer", "hi"]]);
    expect(rt.ledger()).toEqual([{ id: 1, text: "w/sub-1" }]);
  });

  it("has no ledger when it is not a child", () => {
    const rt = make("feature", { child: new ThreadChild("w/sub-1", env, { append() {}, read: () => [] } as never, () => {}) });
    expect(rt.ledger()).toBeUndefined();
  });

  it("reports positive token use to the host and ignores zero and negative", () => {
    const seen: unknown[][] = [];
    const rt = make("subagent", { child: new ThreadChild("w/sub-1", env, undefined, (id: string, n: number) => seen.push([id, n])) });
    rt.recordUsage(5);
    rt.recordUsage(0);
    rt.recordUsage(-1);
    expect(seen).toEqual([["w/sub-1", 5]]);
  });

  it("numbers entries from the thread and from the manager's appends in one sequence", () => {
    const store = new ChildLedger(mkdtempSync(join(tmpdir(), "ledger-")), () => {});
    const rt = make("subagent", { child: new ThreadChild("w/sub-1", env, store, () => {}) });
    rt.appendLedger("parent", "child", "brief", "a");
    store.append("w/sub-1", "system", "parent", "error", "b");
    rt.appendLedger("child", "parent", "result", "c");
    expect(rt.ledger()!.map((e) => e.id)).toEqual([1, 2, 3]);
  });
});
