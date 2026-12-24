/** Seam: src/systems/thread/model/handoff (handoffRows, withoutHandoffs): which cards become hand-off rows. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PendingCard } from "@wolfpack/protocol";
import { handoffRows, withoutHandoffs } from "./handoff.ts";

const pc = (callId: string, tool: string, label = "q") =>
  ({ callId, threadId: "t", raisedAt: "", card: { tool, fields: [{ id: "confirm", kind: "confirm", label }] } }) as unknown as PendingCard;

describe("handoffRows", () => {
  it("turns only thread_open cards into rows named by the work item, and leaves the rest for the ask flow", () => {
    const pending = [pc("a", "ask"), pc("b", "thread_open", "Hand off work-wolfpack-abc1234 Fix the bar to its thread?")];
    assert.deepEqual(handoffRows(pending), [{ id: "handoff-b", kind: "handoff", text: "work-wolfpack-abc1234 Fix the bar", callId: "b" }]);
    const split = withoutHandoffs({ pending });
    assert.deepEqual(
      split.cards.pending.map((p) => p.callId),
      ["a"],
    );
    assert.deepEqual(
      split.handoffs.map((p) => p.callId),
      ["b"],
    );
  });

  it("names the row by the whole question when it lacks the Hand off … to its thread? wrapper", () => {
    assert.equal(handoffRows([pc("c", "thread_open", "Open work-wolfpack-abc1234 now")])[0]?.text, "Open work-wolfpack-abc1234 now");
  });
});
