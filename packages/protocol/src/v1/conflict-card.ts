import { z } from "zod";
import { IdempotencyKeySchema } from "./idempotency.js";
import { RevisionSchema } from "./revision.js";

/** Kept out of outbox.ts: work-approvals imports this, and outbox imports the route table, which imports work-approvals. */
const WORK_METHODS = z.enum(["POST", "PATCH", "PUT", "DELETE"]);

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
