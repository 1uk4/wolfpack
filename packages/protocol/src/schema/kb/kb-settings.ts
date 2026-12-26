/**
 * KB settings and the curation plan (design 09 §6, §11): GET/PATCH /v1/kb/settings, GET /v1/kb/curation/plan.
 *
 * The settings view carries the effective values (stored value, else the tuning default) plus read-only `rules`
 * (the split rules and the curator's models, which are not set here). PATCH takes a partial of the writable part;
 * the hub validates the merged result with `validateKbSettings` and answers 400 `invalid_request` with the reason.
 * There is no within-batch merge setting: the sweep takes one contribution per tick.
 */
import { z } from "zod";

const Score = z.number().min(0).max(1);

export const KbSettingsValuesSchema = z.strictObject({
  curator: z.strictObject({ enabled: z.boolean() }),
  merge: z.strictObject({
    /** Top score below this: create a new entry, no model call. */
    low: Score,
    /** Top score at or above this, with a clear lead: merge, no model call. */
    high: Score,
    /** The lead over the runner-up that `high` needs. */
    margin: Score,
    /** A create whose nearest entry scored at least this gets a second look with both bodies. */
    nearMiss: Score,
    /** Candidates (best first) shown to the model subject check. */
    candidates: z.number().int().min(1).max(10),
    /** Entries longer than this many characters are never merge targets. A value below the oversized threshold (6000) makes nearly nothing mergeable: it is allowed, but turns merging off in practice. */
    sizeLimit: z.number().int().min(1000).max(200_000),
  }),
  rebuild: z.strictObject({ auto: z.boolean() }),
  knowledge: z.strictObject({ enabled: z.boolean() }),
  /** F7-9: the hub's graduation job. `tier` picks the model (main, smart or fast of the model table; default smart); `maxCostUsd` caps ONE graduation's model calls (no monthly cap). `concurrency` is how many graduation previews run at once (default 1; each is a model call, and the rest wait in a queue). */
  graduation: z.strictObject({
    tier: z.enum(["main", "smart", "fast"]),
    maxCostUsd: z.number().gt(0).max(100),
    concurrency: z.number().int().min(1).max(8).optional(),
  }),
});
export type KbSettingsValues = z.infer<typeof KbSettingsValuesSchema>;

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };
export const KbSettingsPatchSchema = z.strictObject({
  curator: KbSettingsValuesSchema.shape.curator.partial().optional(),
  merge: KbSettingsValuesSchema.shape.merge.partial().optional(),
  rebuild: KbSettingsValuesSchema.shape.rebuild.partial().optional(),
  knowledge: KbSettingsValuesSchema.shape.knowledge.partial().optional(),
  graduation: KbSettingsValuesSchema.shape.graduation.partial().optional(),
});
export type KbSettingsPatch = DeepPartial<KbSettingsValues>;

export const KbSettingsViewSchema = z.strictObject({
  settings: KbSettingsValuesSchema,
  /** The values every setting falls back to (today's tuning), so a client can show "default". */
  defaults: KbSettingsValuesSchema,
  /** Read-only: not settable here. */
  rules: z.strictObject({
    /** Today's split rules: not one number. */
    splitAt: z.strictObject({ oversizedChars: z.number(), shardDivisor: z.number(), maxShards: z.number() }),
    /** The curator's model per tier (from the model table); empty when the table cannot be read. */
    models: z.record(z.string(), z.string()),
  }),
});
export type KbSettingsView = z.infer<typeof KbSettingsViewSchema>;

/** The reason a settings object is not allowed, or undefined. Ranges: low < nearMiss < high; margin below high. */
export function validateKbSettings(s: KbSettingsValues): string | undefined {
  const m = s.merge;
  if (!(m.low < m.nearMiss)) return "merge.low must be below merge.nearMiss";
  if (!(m.nearMiss < m.high)) return "merge.nearMiss must be below merge.high";
  if (!(m.margin < m.high)) return "merge.margin must be below merge.high";
  return undefined;
}

export const KbCurationPlanSchema = z.strictObject({
  /** Whether the curator would run a tick now (curator on, knowledge on). */
  curatorRuns: z.boolean(),
  knowledgeEnabled: z.boolean(),
  /** Items waiting in the contributions lane (all of them; `next` lists only the one the next tick takes). */
  queued: z.number().int(),
  /** What the next tick takes: one item per tick. */
  next: z.array(z.strictObject({ wolf: z.string(), file: z.string(), bytes: z.number().int() })),
  /** Expected cost of the next tick, computed without any model call. */
  estimate: z.strictObject({
    embeddings: z.number().int(),
    /** Model calls when the merge band decides (merge or create): the produce call only. */
    modelCallsMin: z.number().int(),
    /** Model calls when the score falls in the ask band: produce plus the subject check (and a near-miss look). */
    modelCallsMax: z.number().int(),
  }),
});
export type KbCurationPlan = z.infer<typeof KbCurationPlanSchema>;
