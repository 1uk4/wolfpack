/** The wolf's side of a fresh start. */
import type { FreshStartBody, PendingCard } from "@wolfpack/protocol";
import { forgetContext } from "@wolfpack/engine/notices/context-notice.js";
import { FRESH_START_WORKING, FreshStartRefused } from "@wolfpack/engine/turn";
import { HttpError } from "../../http-error.js";
import type { WolfdContext } from "../../wolfd-context.js";
import type { ThreadRuntime } from "../thread.js";

const OPEN_CARD = "Answer or skip the open question first.";

/** Every not-closed helper under the home thread, dormant ones (no thread loaded yet) included. */
function helperLines(svc: WolfdContext, homeId: string): string[] {
  const all = svc.threads.summaries();
  const cards = svc.pendingCards() as PendingCard[];
  const under = new Set([homeId]);
  // A child can be listed before its parent: repeat until nothing is added.
  for (let size = 0; size !== under.size;) {
    size = under.size;
    for (const s of all) if (s.parentThreadId && under.has(s.parentThreadId)) under.add(s.id);
  }
  return all
    .filter((s) => s.id !== homeId && under.has(s.id) && !("closed" in s && s.closed))
    .map((s) => {
      const question = cards.filter((c) => c.threadId === s.id).flatMap((c) => c.card.fields.map((f) => f.label));
      return `- ${s.title} (${s.id})${question.length ? `, waiting on the question: ${question.join(" / ")}` : ""}`;
    });
}

export async function freshStartThread(svc: WolfdContext, home: ThreadRuntime, body: FreshStartBody): Promise<void> {
  try {
    await home.conv.freshStart({
      requestId: body.requestId,
      blocked: (toolResult) => {
        if (home.cards.pendingAll().length > 0 || (toolResult !== undefined && !home.seenEntries.has(toolResult as never))) return OPEN_CARD;
        // An answer on its way in (or a turn not yet seen to end) is work too.
        return home.status() === "busy" ? FRESH_START_WORKING : undefined;
      },
      dropSession: async () => svc.opts.releaseSession?.(home.conv),
      page: () => {
        const helpers = helperLines(svc, home.summary.id);
        return helpers.length ? `${body.handoff}\n\nHelpers of this thread:\n${helpers.join("\n")}` : body.handoff;
      },
    });
  } catch (e) {
    if (e instanceof FreshStartRefused) throw new HttpError(e.reason === "memory" ? "memory_unavailable" : "busy", e.message);
    throw e;
  }
  if (svc.opts.den) forgetContext(svc.opts.den, home.conv.id);
}
