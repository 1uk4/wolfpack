import type { ThreadMessage } from "@wolfpack/protocol";
import type { ThreadCardOps } from "../../cards/thread-cards.js";
import { attachmentsInText } from "../attachments.js";

export function presented(page: readonly ThreadMessage[], of: { den: string | undefined; threadId: string; cards: ThreadCardOps }): ThreadMessage[] {
  const { den, threadId, cards } = of;
  const attachmentsOf = (m: ThreadMessage) => {
    const list = den && m.role === "user" ? attachmentsInText(den, threadId, m.text) : [];
    return list.length ? { attachments: list } : {};
  };
  return page.map((m) => ({
    ...m,
    ...(m.tools
      ? {
          tools: m.tools.map((c) => {
            if (c.answer && cards.superseded().delete(c.callId)) cards.persistSuperseded();
            const pr = c.answer ? undefined : cards.superseded().get(c.callId);
            return { ...c, ...(pr?.pageAnswers ? { pageAnswers: pr.pageAnswers } : {}), ...(pr ? { pagesDone: pr.pagesDone } : {}) };
          }),
        }
      : {}),
    ...(m.objects ? { objects: m.objects.map((o) => ({ ...o })) } : {}),
    ...attachmentsOf(m),
  }));
}
