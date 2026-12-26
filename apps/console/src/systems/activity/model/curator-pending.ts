import type { MemoryEvent } from "./feed-state";

/**
 * Entries waiting for the curator. One read of the hub's queue (`api.kb.curationPlan().queued`, taken at `readAt`) is the base; after it the
 * live events move the number: a topic promoted to the curator adds one, a curate-done takes one off. Never below 0. No polling.
 */
export function curatorPending(queued: number, readAt: number, memory: readonly MemoryEvent[]): number {
  let n = queued;
  for (const { event, at } of memory) {
    if (at <= readAt) continue;
    if (event.verb === "memory-promote") n += 1;
    else if (event.verb === "curate-done") n -= 1;
  }
  return Math.max(0, n);
}
