/**
 * The machine outbox item shape.
 *
 * PLACEHOLDER until F1c lands in packages/protocol: this local type stands in for the protocol's outbox item schema.
 * When F1c arrives, replace this file with a re-export and keep `order` as the ordering field.
 * TODO(work-wolfpack-9sgAYMI, F1c): swap for the protocol schema; the validation below mirrors what the hub accepts today.
 */
export const OUTBOX_ITEM_TYPES = ["contribution", "work", "record", "activity"] as const;
export type OutboxItemType = (typeof OUTBOX_ITEM_TYPES)[number];
export const OUTBOX_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;
/** Same charset and length as hubd's idempotencyKeyOf. */
export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;

export interface OutboxItem {
  /** Unique within a machine; also the tail of the file name. */
  id: string;
  type: OutboxItemType;
  /** Total order within a machine: `<13-digit ms>-<6-digit seq>`, derived from the file name. Strictly increasing across restarts. */
  order: string;
  wolf: string;
  /** What replay needs. For a contribution the transport is the worker link; method/path describe the hub intake. */
  method: (typeof OUTBOX_METHODS)[number];
  path: string;
  body: Record<string, unknown>;
  /** Generated once at enqueue; sent as Idempotency-Key on every retry. */
  idempotencyKey: string;
  ifMatch?: string;
  queuedAt: string;
  /** Replay bookkeeping, written durably by the flusher. F4-6/F4-8 surface a blocked head to the owner. */
  attempts?: number;
  lastError?: string;
  /** ISO time before which the flusher will not try this item again (capped exponential backoff). */
  nextAttemptAt?: string;
  /** Set only on a conflicts/ file the hub answered with a pending needs-you card (code "conflict", details.status "pending"): only these are re-sent. */
  held?: { requestId: string };
}

export interface OutboxEnqueue {
  type: OutboxItemType;
  wolf: string;
  method: OutboxItem["method"];
  path: string;
  body: Record<string, unknown>;
  ifMatch?: string;
  /** Caller-chosen key (deterministic keys make a crash between two steps harmless). Default: the item id. */
  idempotencyKey?: string;
}

export function isOutboxItem(o: unknown): o is OutboxItem {
  const i = o as OutboxItem;
  return (
    !!i &&
    typeof i.id === "string" &&
    (OUTBOX_ITEM_TYPES as readonly string[]).includes(i.type) &&
    typeof i.order === "string" &&
    typeof i.wolf === "string" &&
    (OUTBOX_METHODS as readonly string[]).includes(i.method) &&
    typeof i.path === "string" &&
    i.path.startsWith("/") &&
    !!i.body &&
    typeof i.body === "object" &&
    !Array.isArray(i.body) &&
    typeof i.idempotencyKey === "string" &&
    IDEMPOTENCY_KEY_RE.test(i.idempotencyKey)
  );
}
