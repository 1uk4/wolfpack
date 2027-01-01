import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EngineConversation } from "@wolfpack/engine/turn";
import type { ThreadRuntime } from "../threads/thread.js";
import type { ChildCtx } from "./child-ctx.js";
import { threadNeeds } from "./child-needed.js";
import { ChildSet } from "./child-state.js";
import { endTurn } from "./child-turns.js";
import { closeChildrenOf } from "./child-views.js";
import type { ChildRecord } from "./store/subagent-store.js";

const rec = (more: Partial<ChildRecord> = {}) =>
  ({ id: "w/sub-1", name: "one", parentThreadId: "w/feature-x", state: "done", ownerTaskId: "", outbox: [], ...more }) as ChildRecord;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function denWith(asks: string): string {
  const den = mkdtempSync(join(tmpdir(), "needs-"));
  dirs.push(den);
  mkdirSync(join(den, "connections"));
  writeFileSync(join(den, "connections", "tool-asks.json"), asks);
  return den;
}

describe("which children need a thread at startup", () => {
  it("attaches the child an unfinished service call will write to, not one whose call is over", () => {
    const over = { thread: "w/sub-2", phase: "finished", told: true };
    const den = denWith(JSON.stringify({ asks: [{ thread: "w/sub-1", phase: "filed" }, over], intents: [] }));
    const needs = threadNeeds(den, [rec(), rec({ id: "w/sub-2" })]);
    expect([needs(rec()), needs(rec({ id: "w/sub-2" }))]).toEqual([true, false]);
  });

  it("attaches every child when what waits on disk cannot be read", () => {
    expect(threadNeeds(denWith("{ torn"), [rec()])(rec())).toBe(true);
  });
});

describe("a run that is aborted after the child's result was delivered", () => {
  it("is waiting, and so attached after a restart, when it left a question open", async () => {
    const child = rec({ state: "running", runStartedAt: new Date().toISOString(), resuming: undefined });
    const ctx = {
      closed: true,
      records: [child],
      resultDelivered: new Set([child.id]),
      turnChain: new Map(),
      lastError: new Map(),
      idleRetried: new Map(),
      log: { append: () => {} },
      port: { onError: () => {} },
      outbox: { add: () => {} },
      persist: () => {},
      announce: () => {},
    } as unknown as ChildCtx;
    const thread = { ownerInterrupting: () => false, askedQuestion: () => "Which one?" } as unknown as ThreadRuntime;

    await endTurn(ctx, child, thread, "aborted");

    expect(child.state).toBe("waiting");
    expect(threadNeeds(denWith('{"asks":[],"intents":[]}'), [child])(child)).toBe(true);
  });
});

describe("closing the parent of a child with no thread", () => {
  it("announces the child as closed once, and counts it among the closed ones", () => {
    const set = new ChildSet({ load: () => [rec()], save: () => {} }, () => {});
    set.dormant.set("w/sub-1", { conv: {} as EngineConversation, closed: false });
    const announced: string[] = [];
    const close = () =>
      closeChildrenOf(
        { set, env: { wolf: "w", set, parentClosed: () => "Graduated." }, thread: () => undefined, announce: (r) => announced.push(r.id) },
        "w/feature-x",
      );

    expect(close()).toEqual(["w/sub-1"]);
    expect(close()).toEqual(["w/sub-1"]);
    expect(announced).toEqual(["w/sub-1"]);
  });
});
