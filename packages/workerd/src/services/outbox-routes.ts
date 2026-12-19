/**
 * Where an outbox item is SENT. The stored item keeps its contract path (`/v1/work/:id`, `/v1/work/:id/record`, ...); this table
 * maps it to what the hub wants on the wire. Work writes go to /v1/work as stored since F7-3 (docs/architecture/decisions/0066-hub-conflict-card-and-outbox-flip.md;
 * before that they went to /v1/workapi, decision 0032).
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

/** A Record line as the hub takes it: `at`, `src`, `kind`, `text`, `ids`. The contract body carries only `kind` and `text`; the rest is filled from the item. */
function recordLines(item: OutboxItem, workId: string): unknown {
  const lines = (item.body as { lines?: unknown } | null)?.lines;
  if (!Array.isArray(lines)) return lines;
  return lines.map((l) => {
    const line = (l && typeof l === "object" ? l : {}) as Record<string, unknown>;
    return { at: item.enqueuedAt, src: item.wolf ?? "workerd", ids: [workId], ...line };
  });
}

/**
 * The routing table. F7-3 flipped it: /v1/work now answers a stale replay with the conflict card, dedupes every write by Idempotency-Key and
 * serves batch PATCH and the Record route, so create, PATCH, batch PATCH and DELETE are sent as stored (decision 0066). The one row left fills
 * the Record lines the contract body leaves out. F18 removes the legacy paths.
 * Not served yet (sent as stored, refused by the hub): PUT and DELETE /v1/work/:id/hold (F7-5).
 */
export const OUTBOX_WIRE_ROUTES: readonly RouteRule[] = [
  {
    type: "record",
    method: "POST",
    pattern: "/v1/work/:id/record",
    to: (i, id) => ({ method: "POST", path: i.path, body: { ...(i.body as object), lines: recordLines(i, id!) } }),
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
