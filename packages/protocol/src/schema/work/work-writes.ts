/** Hub-scoped work WRITE bodies and responses (hubd). Ported from the agent Work API; the routes are in packages/hubd/src/server.ts. */
import { z } from "zod";
import { WORK_KINDS } from "@wolfpack/work";
import { ThreadModelRefSchema } from "../commands/commands.js";

/** Record caps, in visible characters (HTML comments such as `<!-- src:… -->` id lists do not count). Hub and client share these. */
export const RECORD_CAP_TASK = 6000;
export const RECORD_CAP_FEATURE = 4000;
/** Safety bound on the id comments: total comment characters may not pass this many times the text cap. */
export const RECORD_ID_BOUND_FACTOR = 10;

/** Visible length of a Record section: its text without HTML comments. */
export function recordVisibleLength(rec: string): number {
  // Linear scan (no regex backtracking): an unterminated `<!--` counts as visible text to the end.
  let visible = 0;
  let pos = 0;
  for (;;) {
    const open = rec.indexOf("<!--", pos);
    if (open < 0) break;
    const close = rec.indexOf("-->", open + 4);
    if (close < 0) break;
    visible += open - pos;
    pos = close + 3;
  }
  return visible + (rec.length - pos);
}

/** True when the Record section is over `cap` characters: visible text past the cap, or id comments past the id bound. */
export function recordOverLimit(rec: string, cap: number): boolean {
  const visible = recordVisibleLength(rec);
  return visible > cap || rec.length - visible > cap * RECORD_ID_BOUND_FACTOR;
}

/** The `log_full` message for a `cap`: says which limit tripped, the text limit or the id (comment) limit. */
export function recordFullLimitMessage(rec: string, cap: number): string {
  if (recordVisibleLength(rec) > cap) return `the Record is full (text limit ${cap} characters)`;
  return `the Record is full (id limit ${cap * RECORD_ID_BOUND_FACTOR} characters of src comments)`;
}

/** True when the Record section is over the default cap for `kind` ("feature", else task). */
export function recordOverCap(rec: string, kind: string): boolean {
  return recordOverLimit(rec, kind === "feature" ? RECORD_CAP_FEATURE : RECORD_CAP_TASK);
}

/** The loop block as stored and read. `model` is the pick for this loop; on the wolf's default the key is absent, never null (an older wolf reads the block strictly). Deep validation (cron, prompt, cap) is the hub's, with clear messages. */
export const LoopBlockSchema = z
  .object({
    repeat: z.string(),
    whenBusy: z.enum(["parallel", "wait"]),
    ifOffline: z.enum(["skip", "retry"]),
    enabled: z.boolean(),
    dropAfterMinutes: z.number().int().positive().optional(),
    lastRun: z.object({ at: z.string(), status: z.enum(["ok", "failed", "skipped"]), summary: z.string().max(140) }).nullable(),
    model: ThreadModelRefSchema.optional(),
  })
  .strict();
/** The loop block as written (owner-only). `model`: omitted keeps the current pick, `null` clears it, a ref sets it. */
const LoopBlockWriteSchema = LoopBlockSchema.extend({ model: ThreadModelRefSchema.nullable().optional() });

/** The item as the write routes return it: the folded ledger state (extra fields pass through). */
export const WorkWriteItemSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    kind: z.string(),
    stage: z.string(),
    domain: z.string(),
    assignee: z.string().optional(),
    partOf: z.string().nullable().optional(),
    loop: LoopBlockSchema.optional(),
  })
  .passthrough();
export type WorkWriteItem = z.infer<typeof WorkWriteItemSchema>;

export const CreateWorkRequestSchema = z.object({
  kind: z.enum(WORK_KINDS),
  domain: z.string().min(1),
  title: z.string().min(1),
  assignee: z.string().min(1),
  area: z.string().nullable().optional(),
  partOf: z.string().nullable().optional(),
  successCriteria: z.string().nullable().optional(),
  stage: z.string().optional(),
  standing: z.boolean().optional(),
  loop: LoopBlockWriteSchema.optional(),
});
export type CreateWorkRequest = z.infer<typeof CreateWorkRequestSchema>;
export const CreateWorkResponseSchema = z.object({ id: z.string(), item: WorkWriteItemSchema });
export type CreateWorkResponse = z.infer<typeof CreateWorkResponseSchema>;

export const RECORD_LINE_KINDS = ["decision", "change", "finding", "problem"] as const;
/** `recordAppend`: new Record lines (one per entry, text <= 240 chars, <= 20 per call) stored as `- HH:MM [src·kind] text <!-- src:ids -->`. */
export const RecordLinesSchema = z
  .array(
    z
      .object({ at: z.string(), src: z.string().min(1), kind: z.enum(RECORD_LINE_KINDS), text: z.string().trim().min(1), ids: z.array(z.string()).min(1) })
      .strict(),
  )
  .min(1);
const RelTarget = z.object({ rel: z.string(), target: z.string() });
/**
 * `PATCH /v1/work/:id`. Either one op (exactly one field) or a batch `{ops:[...]}` of single-field ops. Deliberate behaviours: STRICT
 * (an unknown key is `invalid_request`); EXACTLY ONE field per op;
 * `stage` / `note` / `title` / `assignee` must be non-empty; `moveTo` is a non-empty id, or `null` to un-parent (the hierarchy
 * rules still apply: only an item that may stand alone, e.g. a feature, can be un-parented); `successCriteria: ""` clears the
 * criteria. `body` and `assignee` are operator-only (provisional).
 */
/** A calendar slot: `at` ISO 8601 with a zone offset, `minutes` the block length (default 60). `{minutes}` alone sets only the cap and leaves the slot as it is. */
export const ScheduleSchema = z
  .object({ at: z.string().datetime({ offset: true }).optional(), minutes: z.number().int().positive().nullable().optional() })
  .strict()
  .refine((s) => s.at !== undefined || (s.minutes !== undefined && s.minutes !== null), {
    message: "schedule needs `at`, or `minutes` alone to set only the time cap",
  });
export const PatchWorkOpSchema = z
  .object({
    stage: z.string().optional(),
    note: z.string().optional(),
    title: z.string().optional(),
    successCriteria: z.string().optional(),
    assignee: z.string().optional(),
    moveTo: z.string().min(1).nullable().optional(),
    link: RelTarget.optional(),
    unlink: RelTarget.optional(),
    body: z.string().optional(),
    standing: z.boolean().optional(),
    /** Set the loop block, or `null` to remove it. Owner only (a wolf gets 403). */
    loop: z.union([LoopBlockWriteSchema, z.null()]).optional(),
    /** `{at, minutes}`: `at` is ISO 8601 with a zone offset (a value with no zone is `invalid_request`); `null` unschedules. */
    schedule: z.union([ScheduleSchema, z.null()]).optional(),
    /** Replace the `plan`, `notes`, `Prompt` (owner only) or `Record` section of the body. `Record` is matched exactly (case and spacing); any other name (e.g. `log`) is `invalid_request`. */
    section: z.object({ name: z.string(), text: z.string() }).strict().optional(),
    /** `{op:"recordAppend", lines, group?}`: atomically append lines to the `## Record` section (read-modify-write in the hub write queue). Open to any wolf like a note; 409 `log_full` over the Record cap. `group` (features): `Decisions`, `Changes`, `Findings` or `Problems & fixes`. */
    op: z.literal("recordAppend").optional(),
    lines: RecordLinesSchema.optional(),
    group: z.string().optional(),
  })
  .strict();
export type PatchWorkOp = z.infer<typeof PatchWorkOpSchema>;

/** How many fields an op changes: `recordAppend` is one field made of `op`, `lines` and `group`; `id` and `if_match` (a batch op's target and precondition) are not fields. */
export function patchFieldCount(op: Record<string, unknown>): number {
  const keys = Object.keys(op).filter((k) => k !== "id" && k !== "if_match" && op[k] !== undefined);
  const append = keys.filter((k) => k === "op" || k === "lines" || k === "group").length;
  return keys.length - append + (append > 0 ? 1 : 0);
}
/** The single-item PATCH body: exactly one field per op (zero or several is `invalid_request`). */
export const SinglePatchWorkOpSchema = PatchWorkOpSchema.refine((op) => patchFieldCount(op) === 1, { message: "an op must carry exactly one field to change" });
export const PATCH_BATCH_MAX = 50;
/** Batch form: `{ ops: [PatchWorkOp, ...] }`; all-or-nothing, applied in order under one lock, nothing appended if any op fails. */
export const PatchWorkBatchSchema = z
  .object({
    ops: z
      .array(PatchWorkOpSchema.refine((op) => patchFieldCount(op) === 1, { message: "an op must carry exactly one field to change" }))
      .min(1)
      .max(PATCH_BATCH_MAX),
  })
  .strict();
export const PatchWorkRequestSchema = z.union([PatchWorkBatchSchema, SinglePatchWorkOpSchema]);

/** `POST /v1/work/:id/record`: append lines to the item's Record (the lines are `recordAppend`'s). */
export const RecordAppendBodySchema = z.object({ lines: RecordLinesSchema, group: z.string().optional() }).strict();
export type RecordAppendBody = z.infer<typeof RecordAppendBodySchema>;
/** `added` is 0 when every line was already in the Record (a replay); `etag` is the item's ETag after the write. */
export const RecordAppendResponseSchema = z.object({ ok: z.literal(true), etag: z.string(), added: z.number().int().nonnegative() }).strict();
export type RecordAppendResponse = z.infer<typeof RecordAppendResponseSchema>;
export type PatchWorkRequest = z.infer<typeof PatchWorkRequestSchema>;
/** `reassigned`: set by a move that handed a task to another wolf (the task's new holder). Without it zod would strip the field from the client's parse. */
export const WorkItemResponseSchema = z.object({
  item: WorkWriteItemSchema,
  /** `POST /v1/work` answers the new id next to the item. */ id: z.string().optional(),
  /** `GET /v1/work/:id` only: the working document (plan and Record section); null when none. */ body: z.string().nullable().optional(),
  /** The item's ETag `<epoch>.<revision>` after the write (also the `ETag` header). */ etag: z.string().optional(),
  reassigned: z.array(z.object({ id: z.string(), from: z.string().nullable(), to: z.string() })).optional(),
});
export type WorkItemResponse = z.infer<typeof WorkItemResponseSchema>;
/** `POST /v1/work` with an array body answers the created items, in order. */
export const PostWorkResponseSchema = WorkItemResponseSchema.partial({ item: true })
  .extend({ items: z.array(WorkItemResponseSchema).min(1).optional() })
  .strict();

export const DeleteWorkResponseSchema = z.object({ deleted: z.array(z.string()) });
export type DeleteWorkResponse = z.infer<typeof DeleteWorkResponseSchema>;
