/**
 * THE NEEDS-YOU LIST (ticket 4): the cards waiting for the operator across every wolf, the pinned sidebar section's
 * model. PURE: no React, no IO.
 *
 * Truth is the wolves' lists (GET cards + threads); the activity stream only pokes ("needs-you-changed") and the
 * console refetches (notify → fetch, src/core/thread/events.ts).
 */

import type { Card, PendingCard } from "@wolfpack/client";
import { threadHref, threadSlug } from "./thread-adapter.ts";

/** One pending card with the routing facts the list needs (what the console server sends). */
export interface NeedsYouItem {
  wolf: string;
  /** The client's thread id. */
  threadId: string;
  threadTitle: string;
  /** The title of the thread whose sheet answers it, when that is not the asker (a subagent's card). */
  hostTitle?: string;
  /** URL slug of the thread: the answer route is /api/threads/:id/cards/:callId/answer. */
  slug: string;
  /** The page that opens the thread. */
  href: string;
  callId: string;
  card: Card;
  raisedAt: string;
  heldAnswer?: PendingCard["heldAnswer"];
}

/** What one wolf reports: its pending cards and its threads (for titles). */
export interface WolfNeedsYou {
  wolf: string;
  cards: readonly PendingCard[];
  threads: readonly { id: string; title: string; parentThreadId?: string }[];
}

/** Flatten per-wolf reports into the list: oldest first (the one waiting longest on top), stable on ties. */
export function buildNeedsYou(wolves: readonly WolfNeedsYou[]): NeedsYouItem[] {
  const items: NeedsYouItem[] = [];
  for (const w of wolves) {
    for (const p of w.cards) {
      // A subagent's questionnaire is answered from the top thread's sheet (any depth): walk up, guarding against a cycle.
      let host = p.threadId;
      if (p.source?.kind === "subagent") {
        const seenIds = new Set([host]);
        for (
          let up = w.threads.find((t) => t.id === host)?.parentThreadId;
          up && !seenIds.has(up) && w.threads.some((t) => t.id === up);
          up = w.threads.find((t) => t.id === host)?.parentThreadId
        ) {
          host = up;
          seenIds.add(up);
        }
      }
      const title = w.threads.find((t) => t.id === p.threadId)?.title ?? threadSlug(w.wolf, p.threadId);
      items.push({
        wolf: w.wolf,
        threadId: p.threadId,
        threadTitle: title,
        ...(host !== p.threadId ? { hostTitle: w.threads.find((t) => t.id === host)?.title ?? title } : {}),
        slug: threadSlug(w.wolf, p.threadId),
        // A subagent's questionnaire is answered from its parent's sheet: the notification opens the parent thread.
        href: threadHref(w.wolf, host),
        callId: p.callId,
        card: p.card,
        raisedAt: p.raisedAt,
        ...(p.heldAnswer ? { heldAnswer: p.heldAnswer } : {}),
      });
    }
  }
  return sortOldestFirst(items);
}

function sortOldestFirst(items: readonly NeedsYouItem[]): NeedsYouItem[] {
  return items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => Date.parse(a.item.raisedAt) - Date.parse(b.item.raisedAt) || a.i - b.i)
    .map((x) => x.item);
}

/** The card's one-line headline: its title, else the first question. */
export function cardHeadline(card: Card): string {
  return card.title ?? card.fields[0]?.label ?? "Question";
}

/**
 * Fold a fetch into the list: every wolf that `responded` is replaced by `fresh`; a wolf that did not respond keeps
 * its previous items (it is down, not empty).
 */
export function mergeReport(
  prev: readonly NeedsYouItem[],
  responded: readonly string[],
  fresh: readonly NeedsYouItem[],
  /** A full fetch's wolf list: wolves no longer in it lose their items (no ghost cards). Omitted: keep them. */
  listed?: readonly string[],
): NeedsYouItem[] {
  return sortOldestFirst([...prev.filter((i) => !responded.includes(i.wolf) && (!listed || listed.includes(i.wolf))), ...fresh]);
}
