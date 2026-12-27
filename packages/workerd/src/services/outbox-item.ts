/**
 * The machine outbox item: the F1c contract shape (`OutboxItemSchema` in @wolfpack/protocol) plus a few workerd-local
 * sidecar fields that never leave the machine.
 *
 * The contract item is strict: `{id, type, enqueuedAt, seq, method, path, ifMatch?, body}`. The `id` is the Idempotency-Key.
 * workerd keeps its bookkeeping next to it in the same file (docs/architecture/decisions/0032-outbox-sidecar-fields.md):
 * `wolf` (the contribution lane needs it), `attempts`, `lastError`, `nextAttemptAt` and `held`. They are stripped before the
 * contract schema validates the file, so an item is valid exactly when the contract says it is.
 *
 * Settings and secrets cannot be queued: there is no such `type`, `OutboxEnqueue` does not allow one, and `enqueue` runs the
 * contract schema (which pins each type to its own route family) before anything is written.
 */
import {
  OUTBOX_TYPES,
  OutboxItemSchema,
  compareOutbox,
  idempotencyKeyOf,
  type ConflictCard,
  type OutboxItem as ContractOutboxItem,
  type OutboxType,
} from "@wolfpack/protocol";

export { OUTBOX_TYPES, OutboxItemSchema, compareOutbox, idempotencyKeyOf };
export type { ConflictCard, OutboxType };

/** Workerd-local fields stored beside the contract item. Never sent to the hub. */
export interface OutboxMeta {
  /** Contract field of work and record items; typed here so the flusher can read it on any item. Never set on the other types. */
  ifMatch?: string;
  /** The wolf that produced the item. The contribution lane sends it on the worker link. */
  wolf?: string;
  /** Replay bookkeeping, written durably by the flusher. */
  attempts?: number;
  lastError?: string;
  /** ISO time before which the flusher will not try this item again (capped exponential backoff). */
  nextAttemptAt?: string;
  /** Set only on a conflicts/ file the hub answered with a pending needs-you card: only these are re-sent. */
  held?: { requestId: string };
}
const META_KEYS = ["wolf", "attempts", "lastError", "nextAttemptAt", "held"] as const;
/** Keys the set-aside folders add; also not part of the contract item. */
const SETASIDE_KEYS = ["conflictedAt", "response", "rejectedAt", "reason"] as const;

export type OutboxItem = ContractOutboxItem & OutboxMeta;

/** What a caller queues. The id (the Idempotency-Key) is passed to `enqueue` separately. */
export type OutboxEnqueue = {
  type: OutboxType;
  method: ContractOutboxItem["method"];
  path: string;
  body?: unknown;
  /** The ETag the writer saw; required for a write to an existing work item or a Record append. */
  ifMatch?: string;
  wolf?: string;
};

/** Split a stored file into the contract item and its sidecar. Undefined when the contract rejects it. */
export function parseStoredItem(raw: unknown): OutboxItem | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const core: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  const meta: Record<string, unknown> = {};
  for (const k of [...META_KEYS, ...SETASIDE_KEYS]) {
    if (!(k in core)) continue;
    if ((META_KEYS as readonly string[]).includes(k)) meta[k] = core[k];
    delete core[k];
  }
  const parsed = OutboxItemSchema.safeParse(core);
  return parsed.success ? ({ ...parsed.data, ...meta } as OutboxItem) : undefined;
}

/** Why the contract refuses a candidate item (for the enqueue error), or undefined when it is valid. */
export function outboxRefusal(candidate: unknown): string | undefined {
  const r = OutboxItemSchema.safeParse(candidate);
  return r.success
    ? undefined
    : r.error.issues
        .map((i) => `${i.path.join(".") || "item"}: ${i.message}`)
        .join("; ")
        .slice(0, 300);
}
