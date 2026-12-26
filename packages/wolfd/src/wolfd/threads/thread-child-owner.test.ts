import { describe, expect, it } from "vitest";
import { ScriptedEngine } from "../testing/scripted-engine.js";
import { createFocusStore } from "../adapters/focus-store.js";
import { ThreadRuntime } from "./thread.js";

describe("a child thread's owner messages", () => {
  it("submit and abort from the owner go to the host's child hook, with the thread's id", async () => {
    const calls: unknown[] = [];
    const child = {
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
    const childOwner = {
      submit: async (id: string, text: string, whenBusy: string) => {
        calls.push(["submit", id, text, whenBusy]);
        return { messageId: "m1", disposition: "queued" };
      },
      abort: async (id: string) => {
        calls.push(["abort", id]);
      },
    };
    const host = {
      name: "w",
      focus: createFocusStore(undefined),
      settleMs: 10,
      closing: () => false,
      emitWolf() {},
      onError() {},
      stallTimeoutMs: 0,
      den: undefined,
      childOwner,
    } as never;
    const rt = new ThreadRuntime(child as never, new ScriptedEngine({ delayMs: 1 }), host);
    const ack = await rt.submit("hello", "followUp", [], { origin: "owner" });
    await rt.abort({ fromOwner: true });
    expect(ack).toEqual({ messageId: "m1", disposition: "queued" });
    expect(calls).toEqual([
      ["submit", "w/sub-1", "hello", "followUp"],
      ["abort", "w/sub-1"],
    ]);
  });
});
