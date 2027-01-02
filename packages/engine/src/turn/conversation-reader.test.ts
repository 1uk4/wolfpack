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
  it("given several tools, returns the newest card of any and the later results of all", async () => {
    const result = (id: number, toolName: string, extra: object = {}) => ({
      conversationId: 1,
      id,
      model: [{ role: "toolResult", toolName, toolCallId: `c${id}`, ...extra }],
    });
    const conversation = {
      entries: async () => ({ items: [result(4, "bash"), result(3, "subagent_merge"), result(2, "ask", { details: { [CARD_DETAILS_KEY]: card } }), asked] }),
    };
    const reader = createConversationReader({ conversation: async () => conversation } as unknown as Harness);
    const found = await reader.latestCard(1, ["thread_open", "ask", "subagent_merge"], (_card, tool) => tool === "ask");
    expect(found).toMatchObject({ callId: "c2", laterResults: [{ entryId: 3 }] });
  });

  it("marks an answer superseded once another card has been answered after it", async () => {
    expect(await read(asked, answer(2, "old"))).not.toHaveProperty("answerSuperseded");
    expect(await read(asked, answer(2, "old"), answer(3, "other"))).toMatchObject({ status: "answered", answerSuperseded: true });
  });
});

describe("messagesSince", () => {
  it("leaves a fresh start's page and the request for it out: the owner said neither", async () => {
    const entry = (id: number, kind: string, content: string) => ({ conversationId: 1, id, kind, model: [{ role: "user", content }] });
    const request = entry(3, "pi.user", "Never write keys.\n\n[fresh-start id=abc-1]");
    const conversation = { entries: async () => ({ items: [entry(1, "pi.reset", "THE-PAGE"), entry(2, "pi.user", "owner words"), request] }) };
    const reader = createConversationReader({ conversation: async () => conversation } as unknown as Harness);
    expect((await reader.messagesSince(1)).map((m) => (m.message as { content: string }).content)).toEqual(["owner words"]);
  });
});
