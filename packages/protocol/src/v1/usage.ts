/**
 * /v1/usage shapes (design 10-usage §3, §7, §8). Content-free: counts, dollars and names, never prompts or session ids.
 *
 * A machine sends one daily summary per (machine, day) with POST /v1/usage; a re-post replaces that machine's day. A row is one
 * (wolf, workspace, step, item, model) group of that day. `item` rides along so the hub can roll up by feature across machines
 * (resolved at read time through the work parent chain: `by=project`).
 * `day` is the UTC calendar day of the call (the ledger's month files are UTC too).
 */
import { z } from "zod";
import { LimitReadingSchema } from "./limits.js";
import { PageQuerySchema, pageSchema } from "./pagination.js";

const Name = z.string().min(1).max(200);
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Count = z.number().int().nonnegative();
const Usd = z.number().nonnegative();

/** Mirrors STEPS in @wolfpack/usage (usage-log.ts); protocol cannot import it. A drift test in hubd pins them equal. */
export const USAGE_STEPS = ["chat", "subagent", "observe", "consolidate", "distill", "curate", "graduation", "tidy", "other"] as const;
export const UsageStepSchema = z.enum(USAGE_STEPS);

/** The measures every row and every group carries. `unpriced` counts calls with no cost; their dollars are not in the totals. */
export const UsageMeasuresShape = {
  calls: Count,
  input: Count,
  output: Count,
  cacheRead: Count,
  cacheWrite: Count,
  apiUsd: Usd,
  notionalUsd: Usd,
  otherUsd: Usd,
  unpriced: Count,
} as const;

const RowDims = {
  wolf: Name,
  workspace: Name.optional(),
  step: UsageStepSchema,
  item: Name.optional(),
  model: Name.optional(),
} as const;

/** One group of a summary as a machine posts it: the day and the machine are on the body. */
export const UsageSummaryInputRowSchema = z.object({ ...RowDims, ...UsageMeasuresShape }).strict();
export type UsageSummaryInputRow = z.infer<typeof UsageSummaryInputRowSchema>;

export const MAX_USAGE_POST_ROWS = 5000;

/** POST /v1/usage. At most one summary per (machine, day) is kept: a re-post replaces it. */
export const UsageSummaryBodySchema = z.object({ machine: Name, day: Day, rows: z.array(UsageSummaryInputRowSchema).max(MAX_USAGE_POST_ROWS) }).strict();
export type UsageSummaryBody = z.infer<typeof UsageSummaryBodySchema>;

/** `replaced`: this (machine, day) already had a summary. */
export const UsageSummaryAckSchema = z.object({ rows: Count, replaced: z.boolean() }).strict();

/** A stored row, as GET /v1/usage returns it. */
export const UsageSummaryRowSchema = z.object({ day: Day, machine: Name, ...RowDims, ...UsageMeasuresShape }).strict();
export type UsageSummaryRow = z.infer<typeof UsageSummaryRowSchema>;

const Filters = {
  since: Day.optional(),
  until: Day.optional(),
  wolf: Name.optional(),
  machine: Name.optional(),
  workspace: Name.optional(),
  item: Name.optional(),
  step: UsageStepSchema.optional(),
} as const;

/** `since` and `until` are UTC days, both inclusive. */
export const UsageQuerySchema = PageQuerySchema.extend(Filters).strict();
export const UsagePageSchema = pageSchema(UsageSummaryRowSchema);

export const USAGE_GROUP_BYS = ["wolf", "machine", "workspace", "step", "item", "model", "day", "project"] as const;
export const UsageStatsQuerySchema = z.object({ ...Filters, by: z.enum(USAGE_GROUP_BYS) }).strict();
export type UsageStatsQuery = z.infer<typeof UsageStatsQuerySchema>;

/**
 * `key` is the group value; rows with no workspace, item, model or project group under "(none)". Groups sort by key.
 * by=project: `key` is the work item id of the item's nearest feature (else the topmost item of its chain), and every group
 * carries `title`, null when unknown.
 */
export const UsageGroupSchema = z.object({ key: z.string(), title: z.string().nullable().optional(), ...UsageMeasuresShape }).strict();
export const UsageStatsSchema = z
  .object({ by: z.enum(USAGE_GROUP_BYS), groups: z.array(UsageGroupSchema), total: z.object(UsageMeasuresShape).strict() })
  .strict();
export type UsageStats = z.infer<typeof UsageStatsSchema>;

/** GET /v1/wolves/:name/usage: the wolf's own rows by UTC day, for the machine's usage poster. */
export const WolfUsageQuerySchema = z.object({ machine: Name }).strict();
export const WolfUsageSchema = z
  .object({ machine: Name, days: z.array(z.object({ day: Day, rows: z.array(UsageSummaryInputRowSchema).max(MAX_USAGE_POST_ROWS) }).strict()) })
  .strict();

/** GET /v1/wolves/:name/limits: what the wolf's plug-ins report, for the machine's poster. */
export const WolfLimitsSchema = z.object({ readings: z.array(LimitReadingSchema).max(256) }).strict();
