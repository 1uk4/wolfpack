// Pure part of the runaway-kill OS notification: which activity events notify, and their text.
import type { ActivityEvent } from "@wolfpack/protocol";

export interface RunawayNotice {
	key: string;
	title: string;
	body: string;
	/** Thread route to open on click, when the event names one. */
	route?: string;
}

/** Events older than this are history (a reconnect replay), not news. */
export const RUNAWAY_FRESH_MS = 2 * 60_000;

/** A fresh `runaway-killed` event gives one notice; anything else, or a stale one, gives none. */
export function runawayNotice(e: ActivityEvent, now: number): RunawayNotice | null {
	if (e.verb !== "runaway-killed" || now - e.ts > RUNAWAY_FRESH_MS) return null;
	const body = e.detail?.summary ?? `Killed ${e.detail?.count ?? 1} runaway processes`;
	const t = e.actor.threadId;
	return { key: `runaway:${e.id}`, title: `${e.actor.wolf ?? "wolf"} \u00b7 runaway processes killed`, body, ...(t ? { route: `/threads?id=${encodeURIComponent(t)}` } : {}) };
}
