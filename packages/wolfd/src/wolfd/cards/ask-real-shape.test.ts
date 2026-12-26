import { describe, expect, it } from "vitest";
import { CardSchema, ThreadMessageSchema } from "@wolfpack/protocol";
import { CARD_DETAILS_KEY, cardAnswerEntry, cardResult, cardOfToolMessage } from "@wolfpack/engine/turn";
import { askResult } from "../../extensions/ask.js";
import { messagesFromEntries } from "../threads/messages.js";

describe("real ask → card → answer → thread record", () => {
  it("keeps the card, answer, note and closed state on the call", () => {
    const r = askResult({
      pages: [
        {
          title: "Answers in the thread",
          questions: [
            {
              id: "where",
              ask: "Where do answers show?",
              kind: "single",
              context: "Pick **one**.\n\nSee the thread.",
              choices: [
                { label: "In the transcript", value: "transcript", tradeoff: "Where it was raised" },
                { label: "Side panel", value: "panel", tradeoff: "Out of flow" },
                { label: "Both", value: "both", tradeoff: "Duplicate" },
              ],
            },
          ],
        },
      ],
    });
    const card = (r as unknown as { card: never }).card;
    const parsed = CardSchema.safeParse(card);
    const res = cardResult(card);
    const toolMsg = {
      role: "toolResult",
      toolCallId: "c1",
      toolName: "ask",
      content: res.output.map((o) => ({ type: "text", text: o.text })),
      timestamp: 2,
      isError: false,
      details: (res as { details?: unknown }).details,
    };
    //console.log("DETAILS KEYS", Object.keys((res as { details?: object }).details ?? {}), CARD_DETAILS_KEY, !!cardOfToolMessage(toolMsg));
    const entries = [
      {
        id: 1,
        kind: "pi.assistant",
        model: [{ role: "assistant", timestamp: 1, content: [{ type: "toolCall", id: "c1", name: "ask", arguments: { pages: [] } }] }],
      },
      { id: 2, kind: "pi.tool_result", model: [toolMsg] },
      { id: 3, ...cardAnswerEntry({ cards: [{ callId: "c1", answers: { where: { value: "transcript" } }, note: { text: "ok" } }] }) },
    ] as never[];
    const [m] = messagesFromEntries(entries);
    //console.log("CALL", JSON.stringify(m!.tools![0]));
    expect(m!.tools![0]).toMatchObject({ closed: "answered", answer: { where: { value: "transcript" } }, note: { text: "ok" } });
    expect(m!.tools![0]!.card?.paged).toBe(true);
    // The wire schema (what the hub and client validate threads with) keeps every field of the answered call.
    const wire = ThreadMessageSchema.safeParse(JSON.parse(JSON.stringify(m)));
    expect(wire.success).toBe(true);
    expect(wire.success && wire.data.tools![0]).toMatchObject({
      closed: "answered",
      answer: { where: { value: "transcript" } },
      note: { text: "ok" },
      card: { paged: true },
    });
  });
});
