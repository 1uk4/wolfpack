import { describe, expect, it } from "vitest";
import type { Harness } from "@earendil-works/pi-durable";
import { CARD_ANSWER_KIND, CARD_DETAILS_KEY, confirmCard } from "./cards.js";
import { createConversationReader } from "./conversation-reader.js";

const card = confirmCard({ tool: "thread_open", title: "Hand off", question: "Hand it off?" });
const asked = {
  conversationId: 1,
  id: 1,
  model: [{ role: "toolResult", toolName: "thread_open", toolCallId: "old", details: { [CARD_DETAILS_KEY]: card } }],
};
const answer = (id: number, callId: string) => ({
  conversationId: 1,
  id,
  kind: CARD_ANSWER_KIND,
  data: { cards: [{ callId, answers: { confirm: { value: true } } }] },
});

/** The card as read from a conversation with these entries (given oldest first, served newest first). */
const read = (...entries: object[]) => {
  const conversation = { entries: async () => ({ items: [...entries].reverse() }) };
  const reader = createConversationReader({ conversation: async () => conversation } as unknown as Harness);
  return reader.latestCard(1, "thread_open", () => true);
};

describe("latestCard", () => {
  it("marks an answer superseded once another card has been answered after it", async () => {
    expect(await read(asked, answer(2, "old"))).not.toHaveProperty("answerSuperseded");
    expect(await read(asked, answer(2, "old"), answer(3, "other"))).toMatchObject({ status: "answered", answerSuperseded: true });
  });
});
