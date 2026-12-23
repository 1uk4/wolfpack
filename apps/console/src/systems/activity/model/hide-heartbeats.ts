import type { HistoryRow } from "./history-state";

/** Drop idle beats so the list shows real activity: the owner's own actions, the domainless memory-observe pool beat, and a wolf-online that repeats the wolf's previous online/offline row. */
/** The owner's own actions: kept in the log, hidden from the feed. */
const OWNER_ACTIONS = new Set(["needs-you", "answered", "owner-viewing"]);

export function hideHeartbeats<T extends HistoryRow>(rows: readonly T[]): T[] {
  const asc = rows.map((r, i) => ({ r, i })).sort((a, b) => a.r.ts - b.r.ts || b.i - a.i);
  const lastLife = new Map<string, string>();
  const drop = new Set<T>();
  for (const { r } of asc) {
    if (OWNER_ACTIONS.has(r.verb)) drop.add(r);
    else if (r.verb === "memory-observe" && !r.domain) drop.add(r);
    else if (r.verb === "wolf-online" || r.verb === "wolf-offline") {
      const key = r.actor?.wolf ?? "";
      if (r.verb === "wolf-online" && lastLife.get(key) === "wolf-online") drop.add(r);
      lastLife.set(key, r.verb);
    }
  }
  return rows.filter((r) => !drop.has(r));
}
