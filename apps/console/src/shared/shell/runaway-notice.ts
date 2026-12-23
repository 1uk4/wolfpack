// Pure part of the runaway-kill OS notification: which activity events notify, and their text.
import type { ActivityEvent } from "@wolfpack/protocol";

export interface RunawayNotice {
  key: string;
  title: string;
  body: string;
  /** Thread route to open on click, when the event names one. */
  route?: string;
}

/** Events older than this are history, not news. Younger ones notify once even when replayed late (after a hub or network outage). */
export const RUNAWAY_MAX_AGE_MS = 24 * 60 * 60_000;
/** How many announced event ids are remembered. */
export const RUNAWAY_SEEN_MAX = 200;

/** A `runaway-killed` event not yet announced (its id is not in `seen`) and at most a day old gives one notice; anything else gives none. */
export function runawayNotice(e: ActivityEvent, now: number, seen: readonly string[]): RunawayNotice | null {
  if (e.verb !== "runaway-killed" || now - e.ts > RUNAWAY_MAX_AGE_MS || seen.includes(e.id)) return null;
  const n = e.detail?.count ?? 1;
  const body = e.detail?.summary ?? (n === 1 ? "Killed 1 runaway process" : `Killed ${n} runaway processes`);
  const t = e.actor.threadId;
  return {
    key: `runaway:${e.id}`,
    title: `${e.actor.wolf ?? "wolf"} \u00b7 runaway processes killed`,
    body,
    ...(t ? { route: `/threads?id=${encodeURIComponent(t)}` } : {}),
  };
}

/** The seen list with `id` appended, newest last, bounded to RUNAWAY_SEEN_MAX. */
export function rememberSeen(seen: readonly string[], id: string): string[] {
  return [...seen.filter((s) => s !== id), id].slice(-RUNAWAY_SEEN_MAX);
}
