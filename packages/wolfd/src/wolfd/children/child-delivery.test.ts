/** A delivery the parent has only queued: the drain has to come back for it by itself. */
import { describe, expect, it } from "vitest";
import { flush } from "./child-delivery.js";

describe("a delivery the parent queued", () => {
  it("is looked at again when the queued input leaves only after the turn has ended", async () => {
    const parent = {
      summary: { kind: "home" },
      isRunning: false,
      hasQueuedInput: true,
      cards: { pending: () => [] },
      hasUserText: () => false,
      sent: [] as string[],
    };
    const submit = async (text: string) => (parent.sent.push(text), { messageId: "2", disposition: "started" });
    const timers: (() => void)[] = [];
    const rec = { id: "w/sub-1", parentThreadId: "w/home", outbox: [{ id: "d-1", n: 1, text: "done" }] };
    const ctx = {
      closed: false,
      chains: new Map<string, Promise<void>>(),
      records: [rec],
      port: { thread: () => Object.assign(parent, { submit }), knownThread: () => true, onError: () => {} },
      persist: () => {},
      retries: { has: () => false, after: (_k: string, _ms: number, fn: () => void) => void timers.push(fn), backoff: () => 1, resetBackoff: () => {} },
      opts: {},
    };
    flush(ctx as never, "w/home");
    await ctx.chains.get("w/home");
    expect(parent.sent).toEqual([]);
    parent.hasQueuedInput = false; // the withdrawal record arrived in a later batch
    for (const fn of timers.splice(0)) fn();
    await ctx.chains.get("w/home");
    expect(parent.sent).toEqual(["done\n\n[delivery d-1]"]);
    expect(rec.outbox).toEqual([]);
  });
});

describe("a delivery for a loop run", () => {
  const send = async (summary: { kind: string; closed?: boolean }) => {
    const sent: string[] = [];
    const parent = { summary, isRunning: false, hasQueuedInput: false, cards: { pending: () => [] }, hasUserText: () => false };
    const submit = async (text: string) => (sent.push(text), { messageId: "2", disposition: "started" });
    const rec = { id: "w/sub-1", parentThreadId: "w/loop-x", outbox: [{ id: "d-1", n: 1, text: "done" }] };
    const ctx = {
      closed: false,
      chains: new Map<string, Promise<void>>(),
      records: [rec],
      port: { thread: () => Object.assign(parent, { submit }), knownThread: () => true, onError: () => {} },
      persist: () => {},
      retries: { has: () => false, after: () => {}, backoff: () => 1, resetBackoff: () => {} },
      opts: {},
    };
    flush(ctx as never, "w/loop-x");
    await ctx.chains.get("w/loop-x");
    return { sent: sent.length, kept: rec.outbox.length };
  };

  it("reaches a running run and stays in the outbox once the run is over", async () => {
    expect(await send({ kind: "loop" })).toEqual({ sent: 1, kept: 0 });
    expect(await send({ kind: "loop", closed: true })).toEqual({ sent: 0, kept: 1 });
  });
});
