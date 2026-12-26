// Watchdog kills shown on the Pack health section: which recent `runaway-killed` records warn, their text, and which the owner dismissed.
import type { ActivityHistoryRowWire } from "@wolfpack/protocol";

export const KILL_WINDOW_MS = 24 * 3600_000;
export const KILL_WARNING_MAX = 5;
export const KILL_DISMISS_KEY = "wolfpack.pack.dismissedKills";

export interface KillWarning {
  id: string;
  wolf: string;
  thread: string;
  threadId: string | null;
  ts: number;
  command: string;
  ranMin: number;
  reason: string;
  count: number;
}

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
      ts: r.ts,
      command: r.data?.command ?? "unknown command",
      ranMin: Math.max(1, Math.round((r.data?.runtimeS ?? 0) / 60)),
      reason: r.data?.killReason ?? "orphan",
      count: r.data?.count ?? 1,
    }));
}

const REASONS: Record<string, string> = { orphan: "owner gone", cpu: "CPU runaway", "turn-end": "turn end" };
/** The reason in words for the owner. */
export function killReasonText(reason: string): string {
  return REASONS[reason] ?? reason;
}

/** Line 1 of a banner: "Watchdog killed 30 processes" or "1 process". */
export function killTitle(w: KillWarning): string {
  return `Watchdog killed ${w.count} ${w.count === 1 ? "process" : "processes"}`;
}

/** "just now", "4 min ago", "3 h ago". */
export function killAgo(now: number, ts: number): string {
  const m = Math.floor(Math.max(0, now - ts) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ago`;
}

export function readDismissed(store: Pick<Storage, "getItem"> | null): Set<string> {
  try {
    const v: unknown = JSON.parse(store?.getItem(KILL_DISMISS_KEY) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export const KILL_DISMISS_MAX = 100;

/** The ids to store after a dismiss: only ids still in the current records (older ones expired), at most 100, the newest dismissals kept. */
export function pruneDismissed(dismissed: ReadonlySet<string>, records: readonly { id: string }[]): string[] {
  const live = new Set(records.map((r) => r.id));
  return [...dismissed].filter((id) => live.has(id)).slice(-KILL_DISMISS_MAX);
}
