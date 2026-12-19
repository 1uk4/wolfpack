import type { ContributionQueuedBody } from "@wolfpack/protocol";

/** What the worker link reads of a queued item. The services outbox item satisfies it. */
export interface OutboxLaneItem {
  id: string;
  type: string;
  wolf?: string;
  body?: unknown;
}

/** The durable contribution lane the worker link sends from; implemented by services/outbox.ts. */
export interface ContributionOutbox {
  enqueueContribution(wolf: string, contribution: ContributionQueuedBody, id?: string): OutboxLaneItem;
  /** Pending items, oldest first. */
  list(): OutboxLaneItem[];
  /** Dead-letter an item the hub rejected for good. Throws (the item stays queued) if that cannot be made durable. */
  reject(id: string, reason: string): void;
  remove(id: string): void;
}
