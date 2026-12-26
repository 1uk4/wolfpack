/** A sub-agent's delivery the parent only queued: a Stop can still take it back, so it stays in the outbox until the parent has it. */
import { describe, expect, it } from "vitest";
import { flush } from "./child-delivery.js";

function rig() {
  const parent = {
    isRunning: false,
    hasQueuedInput: false,
    cards: { pending: () => [] },
    taken: false,
    sent: [] as string[],
    hasUserText: () => parent.taken,
    async submit(text: string) {
      parent.sent.push(text);
      return { messageId: "2", disposition: "queued" };
    },
  };
  const rec = { id: "w/sub-1", parentThreadId: "w/home", outbox: [{ id: "d-1", n: 1, text: "done" }] };
  const ctx = {
    closed: false,
    chains: new Map<string, Promise<void>>(),
    records: [rec],
    port: { thread: () => parent, knownThread: () => true, onError: () => {} },
    persist: () => {},
    retries: { has: () => false, after: () => {}, backoff: () => 1, resetBackoff: () => {} },
    opts: {},
  };
  const run = async () => {
    flush(ctx as never, "w/home");
    await ctx.chains.get("w/home");
  };
  return { parent, rec, run };
}

describe("a delivery the parent queued", () => {
  it("is sent again when a Stop withdrew it, and dropped once the parent has it", async () => {
    const { parent, rec, run } = rig();
    await run();
    expect(rec.outbox).toHaveLength(1);
    await run(); // the Stop took the queued input back: nothing waiting, nothing placed
    expect(parent.sent).toEqual(["done\n\n[delivery d-1]", "done\n\n[delivery d-1]"]);
    parent.taken = true;
    await run();
    expect(rec.outbox).toEqual([]);
    expect(parent.sent).toHaveLength(2);
  });

  it("is not sent a second time while it is still queued", async () => {
    const { parent, run } = rig();
    await run();
    parent.hasQueuedInput = true;
    await run();
    expect(parent.sent).toHaveLength(1);
  });
});
