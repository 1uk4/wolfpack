/** Hub-scoped work WRITE bodies and responses (hubd). Ported from the agent Work API; see ROUTES.hubCreateWork etc. */
import { z } from "zod";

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

/** True when the Record section is over the cap for `kind`: visible text past the text cap, or id comments past the id bound. */
export function recordOverCap(rec: string, kind: string): boolean {
  const cap = kind === "feature" ? RECORD_CAP_FEATURE : RECORD_CAP_TASK;
  const visible = recordVisibleLength(rec);
  return visible > cap || rec.length - visible > cap * RECORD_ID_BOUND_FACTOR;
}

/** The `log_full` message: says which limit tripped, the text limit or the id (comment) limit. */
export function recordFullMessage(rec: string, kind: string): string {
  const cap = kind === "feature" ? RECORD_CAP_FEATURE : RECORD_CAP_TASK;
  if (recordVisibleLength(rec) > cap) return `the Record is full (text limit ${cap} characters)`;
  return `the Record is full (id limit ${cap * RECORD_ID_BOUND_FACTOR} characters of src comments)`;
}

export const WORK_KINDS = ["initiative", "feature", "task", "issue", "spike", "idea"] as const;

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
});
export type CreateWorkRequest = z.infer<typeof CreateWorkRequestSchema>;
export const CreateWorkResponseSchema = z.object({ id: z.string(), item: WorkWriteItemSchema });
export type CreateWorkResponse = z.infer<typeof CreateWorkResponseSchema>;

export const RECORD_LINE_KINDS = ["decision", "change", "finding", "problem"] as const;
/** `recordAppend`: new Record lines (one per entry, text <= 240 chars, <= 20 per call) stored as `- HH:MM [src·kind] text <!-- src:ids -->`. */
export const RecordLinesSchema = z.array(z.object({ at: z.string(), src: z.string().min(1), kind: z.enum(RECORD_LINE_KINDS), text: z.string().trim().min(1), ids: z.array(z.string()).min(1) }).strict()).min(1);
const RelTarget = z.object({ rel: z.string(), target: z.string() });
/**
 * `PATCH /v1/work/:id`. Either one op (exactly one field) or a batch `{ops:[...]}` of single-field ops. Deliberate behaviours: STRICT
 * (an unknown key is `invalid_request`); EXACTLY ONE field per op;
 * `stage` / `note` / `title` / `assignee` must be non-empty; `moveTo` is a non-empty id, or `null` to un-parent (the hierarchy
 * rules still apply: only an item that may stand alone, e.g. a feature, can be un-parented); `successCriteria: ""` clears the
 * criteria. `body` and `assignee` are operator-only (provisional).
 */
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
    schedule: z.object({ scheduledFor: z.string().nullable(), durationMinutes: z.number().nullable().optional() }).optional(),
    /** Replace the `plan`, `notes` or `Record` section of the body. `Record` is matched exactly (case and spacing); any other name (e.g. `log`) is `invalid_request`. */
    section: z.object({ name: z.string(), text: z.string() }).strict().optional(),
    /** `{op:"recordAppend", lines, group?}`: atomically append lines to the `## Record` section (read-modify-write in the hub write queue). Open to any wolf like a note; 409 `log_full` over the Record cap. `group` (features): `Decisions`, `Changes`, `Findings` or `Problems & fixes`. */
    op: z.literal("recordAppend").optional(),
    lines: RecordLinesSchema.optional(),
    group: z.string().optional(),
  })
  .strict();
export type PatchWorkOp = z.infer<typeof PatchWorkOpSchema>;
export const PATCH_BATCH_MAX = 50;
/** Batch form: `{ ops: [PatchWorkOp, ...] }`; all-or-nothing, applied in order under one lock, nothing appended if any op fails. */
export const PatchWorkBatchSchema = z.object({ ops: z.array(PatchWorkOpSchema).min(1).max(PATCH_BATCH_MAX) }).strict();
export const PatchWorkRequestSchema = z.union([PatchWorkBatchSchema, PatchWorkOpSchema]);
export type PatchWorkRequest = z.infer<typeof PatchWorkRequestSchema>;
/** `reassigned`: set by a move that handed a task to another wolf (the task's new holder). Without it zod would strip the field from the client's parse. */
export const WorkItemResponseSchema = z.object({ item: WorkWriteItemSchema, reassigned: z.array(z.object({ id: z.string(), from: z.string().nullable(), to: z.string() })).optional() });
export type WorkItemResponse = z.infer<typeof WorkItemResponseSchema>;

export const DeleteWorkResponseSchema = z.object({ deleted: z.array(z.string()) });
export type DeleteWorkResponse = z.infer<typeof DeleteWorkResponseSchema>;
