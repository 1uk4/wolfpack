// The ask dock's pure cursor rules: which paged card shows, and where a revised card's reached page lands.
import type { PendingCard } from "@wolfpack/protocol";

/** Index of the card the cursor (a call id) names among the paged cards; an unknown or null cursor is the oldest card. */
export function dockIndex(paged: readonly Pick<PendingCard, "callId">[], cursor: string | null): number {
  return Math.max(
    0,
    paged.findIndex((c) => c.callId === cursor),
  );
}

/** A page kept across an ask_revise that left fewer pages lands on the last page. */
export const clampPage = (page: number, total: number): number => Math.min(page, Math.max(0, total - 1));
