// Where a Needs you row can take the owner. Pure.
import type { AnyThreadSummary, NeedsYouItem } from "@wolfpack/protocol";

export interface OpenTarget {
  label: "Open thread" | "Open item";
  href: string;
  threadId?: string;
}

/**
 * The thread only when the item names its wolf and thread (the host thread for a sub-agent's) and that thread is in the console's list and open,
 * so a link never lands in another chat. Else the work item, else nothing.
 */
export function openTarget(item: NeedsYouItem, threads: readonly AnyThreadSummary[], itemLink: (id: string) => string): OpenTarget | null {
  const id = item.hostThreadId ?? item.threadId;
  if (item.wolf && id && threads.some((t) => t.id === id && t.wolf === item.wolf && !t.closed && !t.archived))
    return { label: "Open thread", href: `#/threads?id=${encodeURIComponent(id)}`, threadId: id };
  return item.workId ? { label: "Open item", href: itemLink(item.workId) } : null;
}
