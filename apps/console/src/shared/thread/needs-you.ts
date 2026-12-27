/**
 * THE NEEDS-YOU LIST (ticket 4): the cards waiting for the operator across every wolf, the pinned sidebar section's
 * model, and the pure logic that decides when an OS notification fires. PURE: no React, no IO.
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

/** Stable key of an item across wolves (call ids are only unique per thread). */
export const itemKey = (i: Pick<NeedsYouItem, "wolf" | "threadId" | "callId">): string => `${i.wolf}\n${i.threadId}\n${i.callId}`;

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

// ------------------------------------------------------------ notifications

/** An OS notification to show: the wolf and thread in the title, the card question in the body. */
export interface NeedsYouNotification {
  /** Dedupe key: the first newly pending card of the thread. */
  key: string;
  title: string;
  body: string;
  /** Where clicking it goes. */
  href: string;
}

export interface NotifyState {
  /** Cards seen so far (notified or not): a card is announced at most once. */
  seen: ReadonlySet<string>;
  /** Wolves whose first report has been taken (a wolf that was down at first load is primed when it first answers). */
  primedWolves: ReadonlySet<string>;
  /** A snapshot without per-wolf `responded` primed everyone. */
  primedAll: boolean;
}

export const INITIAL_NOTIFY_STATE: NotifyState = { seen: new Set(), primedWolves: new Set(), primedAll: false };

/**
 * Decide the notifications for a new snapshot of the list. A thread TRANSITIONS into needs-you when a card of it appears
 * that has not been seen: one notification per such thread (its first new card), deduped per card across snapshots, so
 * a refetch, a reconnect or a held-answer update never fires again. Nothing fires for the very first snapshot, and
 * nothing while the window is focused (the operator is looking at it; those cards are still marked seen).
 */
export function planNotifications(
  state: NotifyState,
  items: readonly NeedsYouItem[],
  opts: { focused: boolean; /** Wolves that answered this snapshot: only their settled cards are forgotten. Omitted: all. */ responded?: readonly string[] },
): { notifications: NeedsYouNotification[]; state: NotifyState } {
  const seen = new Set(state.seen);
  const byThread = new Map<string, NeedsYouItem>();
  for (const item of items) {
    const key = itemKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    const thread = `${item.wolf}\n${item.href}`; // by where it opens: a subagent's card and its parent's own share one notification
    if (!byThread.has(thread)) byThread.set(thread, item);
  }
  // Forget cards that left the list so the set stays bounded (a card never comes back once settled), but only for
  // wolves that actually reported: a wolf that is down keeps its keys, so its returning cards do not re-notify.
  const live = new Set(items.map(itemKey));
  const reported = opts.responded ? new Set(opts.responded) : undefined;
  for (const k of seen) if (!live.has(k) && (!reported || reported.has(k.split("\n")[0]!))) seen.delete(k);
  const notifications: NeedsYouNotification[] = [];
  if (!opts.focused) {
    for (const item of byThread.values()) {
      if (!state.primedAll && !state.primedWolves.has(item.wolf)) continue; // that wolf's first report only primes
      notifications.push({
        key: itemKey(item),
        title: `${item.wolf} · ${item.hostTitle ?? item.threadTitle}`,
        body: item.card.fields[0]?.label ?? cardHeadline(item.card),
        href: item.href,
      });
    }
  }
  const primedWolves = new Set(state.primedWolves);
  for (const w of opts.responded ?? []) primedWolves.add(w);
  return { notifications, state: { seen, primedWolves, primedAll: state.primedAll || opts.responded === undefined } };
}
