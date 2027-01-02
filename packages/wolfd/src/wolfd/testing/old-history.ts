import { ENGINE_CONTEXT, cardAnswerEntry, type CardAnswerData } from "@wolfpack/engine/turn";
import type { TestWolf } from "./test-wolf.js";

export const OLD_AT = Date.UTC(2026, 0, 1);

type Draft = {
  kind: string;
  head?: number;
  data?: Record<string, unknown>;
  model?: unknown[];
};

const usage = {
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 2,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
export const oldUser = (text: string, at = OLD_AT): Draft => ({
  kind: "pi.user",
  model: [{ role: "user", content: text, timestamp: at }],
});
export const oldReply = (content: unknown[], at = OLD_AT): Draft => ({
  kind: "pi.assistant",
  model: [
    {
      role: "assistant",
      content,
      api: "faux",
      provider: "faux",
      model: "m",
      usage,
      stopReason: "stop",
      timestamp: at,
    },
  ],
});
export const oldResult = (callId: string, toolName: string, text: string, details?: unknown): Draft => ({
  kind: "pi.tool-result",
  model: [
    {
      role: "toolResult",
      toolCallId: callId,
      toolName,
      content: [{ type: "text", text }],
      ...(details ? { details } : {}),
      isError: false,
      timestamp: OLD_AT,
    },
  ],
});
export const oldAnswer = (cards: unknown[]): Draft => ({
  ...(cardAnswerEntry({ cards } as CardAnswerData) as {
    kind: string;
    data: Record<string, unknown>;
  }),
  model: [{ role: "user", content: "answered", timestamp: OLD_AT }],
});
export const oldCompaction = (summary: string, head: number): Draft => ({
  kind: "pi.compaction",
  head,
  data: { reason: "manual" },
  model: [
    {
      role: "user",
      content: `<summary>\n${summary}\n</summary>`,
      timestamp: OLD_AT,
    },
  ],
});

export async function writeHistory(
  tw: TestWolf,
  write: (append: (draft: Draft) => Promise<number>) => Promise<void>,
  conversationId = tw.wolf.conversation.id,
): Promise<void> {
  const conversation = Number(conversationId) as never;
  await tw.wolf.engine.harness.commit((tx) => write(async (draft) => Number((await tx.appendEntry(conversation, draft as never)).id)), ENGINE_CONTEXT);
}
