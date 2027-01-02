/** Seam: ask-mounts firstPaged / livePaged: a hand-off confirmation (paged, tool thread_open) never becomes the ask dock's questionnaire. */
import "../../../../testing/dom.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PendingCard } from "@wolfpack/protocol";

const { firstPaged, livePaged } = await import("./ask-mounts.tsx");

const pc = (callId: string, tool: string) => ({ callId, threadId: "t", raisedAt: "", card: { tool, paged: true, fields: [] } }) as unknown as PendingCard;

describe("ask dock and hand-offs", () => {
  it("skips a paged hand-off card, however early it was raised", () => {
    const cards = [pc("h", "thread_open"), pc("a", "ask")];
    assert.equal(firstPaged(cards)?.callId, "a");
    assert.deepEqual(
      livePaged(cards, "t").map((c) => c.callId),
      ["a"],
    );
    assert.equal(firstPaged([pc("h", "thread_open")]), undefined);
  });

  it("keeps every questionnaire that stays in the thread's queue, oldest first", () => {
    const stays = (id: string) => ({ ...pc(id, "ask"), card: { ...pc(id, "ask").card, meta: { stays: true } } });
    assert.deepEqual(
      livePaged([stays("a"), stays("b")], "t").map((c) => c.callId),
      ["a", "b"],
    );
  });
});
