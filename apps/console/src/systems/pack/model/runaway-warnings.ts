// Watchdog kills shown on the Pack health section: which recent `runaway-killed` records warn, their text, and which the owner dismissed.
import type { ActivityHistoryRowWire } from "@wolfpack/protocol";

export const KILL_WINDOW_MS = 24 * 3600_000;
export const KILL_WARNING_MAX = 5;
export const KILL_DISMISS_KEY = "wolfpack.pack.dismissedKills";

export interface KillWarning { id: string; wolf: string; thread: string; threadId: string | null; command: string; ranMin: number; reason: string; count: number }

/** The warnings: runaway-killed records of the last 24 h, minus dismissed ones, newest first, at most 5. */
export function killWarnings(records: readonly ActivityHistoryRowWire[], now: number, dismissed: ReadonlySet<string>): KillWarning[] {
	return records
		.filter((r) => r.verb === "runaway-killed" && now - r.ts <= KILL_WINDOW_MS && !dismissed.has(r.id))
		.sort((a, b) => b.ts - a.ts)
		.slice(0, KILL_WARNING_MAX)
		.map((r) => ({
			id: r.id,
			wolf: r.actor?.wolf ?? "wolf",
			thread: r.actor?.title ?? r.actor?.threadId ?? "unknown thread",
			threadId: r.actor?.threadId ?? null,
			command: r.data?.command ?? "unknown command",
			ranMin: Math.max(1, Math.round((r.data?.runtimeS ?? 0) / 60)),
			reason: r.data?.killReason ?? "orphan",
			count: r.data?.count ?? 1,
		}));
}

/** The banner line: "howler · Fix build · `sleep 900` · ran 15 min · killed (orphan)", plus " · 3 processes" when a batch had several. */
export function killText(w: KillWarning): string {
	return `${w.wolf} · ${w.thread} · \`${w.command}\` · ran ${w.ranMin} min · killed (${w.reason})${w.count > 1 ? ` · ${w.count} processes` : ""}`;
}

export function readDismissed(store: Pick<Storage, "getItem"> | null): Set<string> {
	try {
		const v: unknown = JSON.parse(store?.getItem(KILL_DISMISS_KEY) ?? "[]");
		return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
	} catch { return new Set(); }
}
