import { describe, expect, it } from "vitest";
import { steerConversation, stopConversation } from "./interrupt.js";

describe("stopConversation", () => {
  it("kills first, writes the cut note, answers the request, then runs the final step", async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const r = await stopConversation({
      abort: async () => void order.push("abort"),
      note: async () => void order.push("note"),
      finalStep: async (i) => {
        await gate;
        order.push(i.includes("stopped while") ? "final" : "bad");
      },
      fallback: async () => void order.push("fallback"),
    });
    expect(order).toEqual(["abort", "note"]); // answered while the model has not replied yet
    release();
    await r.final;
    expect(order).toEqual(["abort", "note", "final"]);
  });
  it("records a fallback line when the final step hangs past the timeout", async () => {
    const lines: string[] = [];
    const r = await stopConversation(
      { abort: async () => {}, note: async () => {}, finalStep: () => new Promise(() => {}), fallback: async (l) => void lines.push(l) },
      20,
    );
    await r.final;
    expect(lines).toEqual(["stopped by owner; the cut command's state is unknown, check it first"]);
  });
});

describe("steerConversation", () => {
  it("cuts a busy conversation, notes the cut, then delivers once, after the abort", async () => {
    const order: string[] = [];
    const r = await steerConversation({
      tryStart: async () => "busy" as const,
      abort: async () => void order.push("abort"),
      note: async () => void order.push("note"),
      deliver: async () => (order.push("deliver"), "sent"),
    });
    expect(order).toEqual(["abort", "note", "deliver"]);
    expect(r).toBe("sent");
  });
  it("does not abort an idle conversation", async () => {
    const order: string[] = [];
    await steerConversation({ tryStart: async () => "started", abort: async () => void order.push("abort"), note: async () => {}, deliver: async () => "x" });
    expect(order).toEqual([]);
  });
});
