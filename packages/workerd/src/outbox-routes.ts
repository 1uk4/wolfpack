/**
 * Where an outbox item is SENT. The stored item keeps its contract path (`/v1/work/:id`, `/v1/work/:id/record`, ...); this table
 * maps it to the route the hub serves TODAY with the right semantics (needs-you card on a stale If-Match, Idempotency-Key dedupe).
 * Flipping an op to the contract route later is a one-line edit here (docs/architecture/decisions/0032-outbox-sidecar-fields.md,
 * "hub follow-ups (F5/F7)"): delete the entry once the hub serves it on /v1 with the same semantics. F18 removes the legacy paths.
 *
 * Contributions travel on the worker link and activity already posts to `/v1/activity`: both are sent as stored.
 */
import type { OutboxItem } from "./outbox-item.js";

export interface WireRequest {
  method: string;
  path: string;
  body: unknown;
}

interface RouteRule {
  type: OutboxItem["type"];
  method: string;
  /** The stored contract path, with `:id` for the work id. */
  pattern: string;
  /** The request to send instead. */
  to: (item: OutboxItem, id: string | undefined) => WireRequest;
}

/** A Record line as the hub's work proxy takes it: `at`, `src`, `kind`, `text`, `ids`. The contract body carries only `kind` and `text`; the rest is filled from the item. */
function recordLines(item: OutboxItem, workId: string): unknown {
  const lines = (item.body as { lines?: unknown } | null)?.lines;
  if (!Array.isArray(lines)) return lines;
  return lines.map((l) => {
    const line = (l && typeof l === "object" ? l : {}) as Record<string, unknown>;
    return { at: item.enqueuedAt, src: item.wolf ?? "workerd", ids: [workId], ...line };
  });
}

/**
 * The routing table. One row per (type, method, stored path).
 * Hub gaps this covers (0032): /v1/work/:id raises no needs-you card and does not dedupe by Idempotency-Key; POST /v1/work/:id/record
 * and batch PATCH /v1/work are 405; the legacy proxy raises the card on a stale replay and dedupes by key.
 * Not mapped (no legacy equivalent, sent as stored and refused by the hub today): DELETE /v1/work/:id, PUT and DELETE /v1/work/:id/hold,
 * batch PATCH /v1/work.
 */
export const OUTBOX_WIRE_ROUTES: readonly RouteRule[] = [
  { type: "work", method: "POST", pattern: "/v1/work", to: (i) => ({ method: "POST", path: "/v1/workapi/work", body: i.body }) },
  { type: "work", method: "PATCH", pattern: "/v1/work/:id", to: (i, id) => ({ method: "PATCH", path: `/v1/workapi/work/${id}`, body: i.body }) },
  {
    type: "record",
    method: "POST",
    pattern: "/v1/work/:id/record",
    to: (i, id) => ({ method: "PATCH", path: `/v1/workapi/work/${id}`, body: { op: "recordAppend", lines: recordLines(i, id!) } }),
  },
];

function match(pattern: string, path: string): { id?: string } | undefined {
  const p = pattern.split("/");
  const a = path.split("/");
  if (p.length !== a.length) return undefined;
  let id: string | undefined;
  for (let n = 0; n < p.length; n++) {
    if (p[n] === ":id") id = a[n];
    else if (p[n] !== a[n]) return undefined;
  }
  return { id };
}

/** The request to put on the wire for an item: the table's mapping, or the item as stored. */
export function wireRequestOf(item: OutboxItem): WireRequest {
  for (const r of OUTBOX_WIRE_ROUTES) {
    if (r.type !== item.type || r.method !== item.method) continue;
    const m = match(r.pattern, item.path);
    if (m) return r.to(item, m.id);
  }
  return { method: item.method, path: item.path, body: item.body };
}
