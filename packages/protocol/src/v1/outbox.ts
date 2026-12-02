/**
 * Outbox item and conflict card (design 13 §6 "Outbox" and "Conflicts", 06 §1 "Idempotency"). Wire shapes only: workerd
 * owns the queue (F12) and the hub raises the card (F4/F7).
 *
 * Outbox: one workerd-owned queue, one directory, one id scheme, replayed in enqueue order. An item is a discriminated
 * union on `type`: `work` | `record` | `activity` | `contribution`. Settings and secrets are NOT representable: no such
 * `type` exists, and each type's request is pinned to its own route family, so an item cannot smuggle them in.
 *
 * - `id` is stable and doubles as the `Idempotency-Key` the replay sends (`idempotencyKeyOf`).
 * - Order is `seq` first (a per-machine monotonic counter, so a wall-clock jump or skew never reorders the queue), then
 *   `enqueuedAt`, then `id`, so the order is total. `compareOutbox` is the contract.
 * - `work` and `record` carry `ifMatch` (the revision the writer saw, `"<n>"`) when they change an existing item; the
 *   exact rule per route is on `WorkOutboxItemSchema`.
 * - Method and path of `work` and `record` items must be a real route in the v1 table (`findV1Route`). The one exception
 *   is `POST /v1/activity` (`ACTIVITY_OUTBOX_PATH`), which joins the table in F11.
 *
 * Conflict card: a replay that gets 412 `precondition_failed` stops. The hub (back by then) raises a needs-you card
 * carrying both versions. There is no last-write-wins: the only resolutions are to apply the queued write on top of the
 * current item (a fresh `If-Match`) or to drop it.
 */
import { z } from "zod";
import { IdempotencyKeySchema } from "./idempotency.js";
import { RevisionSchema, parseEtag } from "./revision.js";
import { findV1Route } from "./routes.js";

const OutboxBase = {
  /** Stable id; also the `Idempotency-Key` of every replay attempt. */
  id: IdempotencyKeySchema,
  enqueuedAt: z.string().datetime(),
  /** Monotonic per outbox, assigned at enqueue. */
  seq: z.number().int().nonnegative(),
};

/** An ETag such as `3fa9c01b.3`: the same grammar as `parseEtag`. */
const IfMatchEtag = z.string().refine((v) => parseEtag(v) !== undefined, 'must be an ETag such as 3fa9c01b.3');

const ID_SEGMENT = /^[A-Za-z0-9_-]+$/;

/**
 * The v1 route template (`/v1/work/:id/hold`) a concrete path stands for, or undefined. A work id is one plain segment
 * (no `.`, `..`, `%` or `/`), and `requests` is never an id: `/v1/work/requests` is the approvals family.
 */
function workRouteTemplate(path: string): string | undefined {
  const parts = path.split("/");
  if (parts[0] !== "" || parts[1] !== "v1" || parts[2] !== "work") return undefined;
  const rest = parts.slice(3);
  if (rest.length === 0) return "/v1/work";
  const [id, ...tail] = rest as [string, ...string[]];
  if (!ID_SEGMENT.test(id) || id === "requests" || tail.length > 1) return undefined;
  return tail.length === 0 ? "/v1/work/:id" : `/v1/work/:id/${tail[0]}`;
}

/** Route keys (`METHOD template`) each type may carry; each must also exist in the v1 route table. */
const WORK_ROUTES = new Set(["POST /v1/work", "PATCH /v1/work", "PATCH /v1/work/:id", "DELETE /v1/work/:id", "PUT /v1/work/:id/hold", "DELETE /v1/work/:id/hold"]);
const RECORD_ROUTES = new Set(["POST /v1/work/:id/record"]);

/**
 * `ifMatch` is optional only where no single existing item is targeted: a create (`POST /v1/work`, where it must be
 * absent) and batch `PATCH /v1/work`, where each op carries its own `if_match` in the body (batch.ts).
 */
const IF_MATCH_OPTIONAL = new Set(["POST /v1/work", "PATCH /v1/work"]);

function routeKeyIn(allowed: Set<string>, method: string, path: string): string | undefined {
  const template = workRouteTemplate(path);
  if (template === undefined) return undefined;
  const key = `${method} ${template}`;
  return allowed.has(key) && findV1Route(method, template) !== undefined ? key : undefined;
}

const WORK_METHODS = z.enum(["POST", "PATCH", "PUT", "DELETE"]);

export const WorkOutboxItemSchema = z
  .object({
    ...OutboxBase,
    type: z.literal("work"),
    method: WORK_METHODS,
    path: z.string(),
    ifMatch: IfMatchEtag.optional(),
    body: z.unknown().optional(),
  })
  .strict()
  .superRefine((item, ctx) => {
    const key = routeKeyIn(WORK_ROUTES, item.method, item.path);
    if (key === undefined) return void ctx.addIssue({ code: "custom", path: ["path"], message: "method and path must be a work write in the v1 route table" });
    if (key === "POST /v1/work" && item.ifMatch !== undefined) ctx.addIssue({ code: "custom", path: ["ifMatch"], message: "a create has no ifMatch" });
    if (!IF_MATCH_OPTIONAL.has(key) && item.ifMatch === undefined) ctx.addIssue({ code: "custom", path: ["ifMatch"], message: "ifMatch is required for a write to an existing item" });
  });

export const RecordOutboxItemSchema = z
  .object({
    ...OutboxBase,
    type: z.literal("record"),
    method: z.literal("POST"),
    path: z.string(),
    ifMatch: IfMatchEtag,
    body: z.unknown(),
  })
  .strict()
  .superRefine((item, ctx) => {
    if (routeKeyIn(RECORD_ROUTES, item.method, item.path) === undefined) ctx.addIssue({ code: "custom", path: ["path"], message: "must be POST /v1/work/<id>/record" });
  });

/**
 * `POST /v1/activity` is today's hub route and is NOT in `routes.ts` yet: F11 (14-plan) rewrites it as append-then-publish
 * and adds it to the v1 table. Until then the activity item pins this literal path; it is the one exception to "paths come
 * from the route table".
 */
export const ACTIVITY_OUTBOX_PATH = "/v1/activity";

export const ActivityOutboxItemSchema = z
  .object({ ...OutboxBase, type: z.literal("activity"), method: z.literal("POST"), path: z.literal(ACTIVITY_OUTBOX_PATH), body: z.unknown() })
  .strict();

export const ContributionOutboxItemSchema = z
  .object({ ...OutboxBase, type: z.literal("contribution"), method: z.literal("POST"), path: z.literal("/v1/contributions"), body: z.unknown() })
  .strict();

export const OUTBOX_TYPES = ["work", "record", "activity", "contribution"] as const;
export type OutboxType = (typeof OUTBOX_TYPES)[number];

export const OutboxItemSchema = z.discriminatedUnion("type", [
  WorkOutboxItemSchema,
  RecordOutboxItemSchema,
  ActivityOutboxItemSchema,
  ContributionOutboxItemSchema,
]);
export type OutboxItem = z.infer<typeof OutboxItemSchema>;

/** The `Idempotency-Key` for an item's replay. */
export function idempotencyKeyOf(item: Pick<OutboxItem, "id">): string {
  return item.id;
}

/** Replay order: `seq`, then `enqueuedAt`, then `id`. Use as an `Array.sort` comparator. */
export function compareOutbox(a: Pick<OutboxItem, "seq" | "enqueuedAt" | "id">, b: Pick<OutboxItem, "seq" | "enqueuedAt" | "id">): number {
  if (a.seq !== b.seq) return a.seq - b.seq;
  if (a.enqueuedAt !== b.enqueuedAt) return a.enqueuedAt < b.enqueuedAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The needs-you card's own resolutions. No `overwrite` or `keep_mine`: last-write-wins does not exist. */
export const CONFLICT_RESOLUTIONS = ["reapply", "discard"] as const;

/**
 * A needs-you card the hub raises on a replay 412. `queued` is the write the machine tried; `current` is the item as the
 * hub has it now. Both stay visible so the owner decides.
 */
export const ConflictCardSchema = z
  .object({
    kind: z.literal("conflict"),
    /** The outbox item id (= the Idempotency-Key). One card per queued write. */
    outboxId: IdempotencyKeySchema,
    /** Only writes that carry `If-Match` can conflict: work and record. */
    outboxType: z.enum(["work", "record"]),
    itemId: z.string().min(1),
    /** The revision the queued write was based on (its `If-Match`). */
    expectedRevision: RevisionSchema,
    /** The item's revision now. Always differs from `expectedRevision`. */
    currentRevision: RevisionSchema,
    queued: z.object({ method: WORK_METHODS, path: z.string().min(1), body: z.unknown().optional() }).strict(),
    current: z.record(z.string(), z.unknown()),
    machine: z.string().min(1),
    raisedAt: z.string().datetime(),
    resolutions: z.array(z.enum(CONFLICT_RESOLUTIONS)).min(1),
  })
  .strict()
  .refine((c) => c.expectedRevision !== c.currentRevision, { message: "a conflict needs different revisions", path: ["currentRevision"] });
export type ConflictCard = z.infer<typeof ConflictCardSchema>;
