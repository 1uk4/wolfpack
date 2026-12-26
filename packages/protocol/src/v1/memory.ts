/**
 * Memory settings and the consolidation plan (design 08 §5): GET/PATCH /v1/wolves/:name/memory/settings and
 * GET /v1/wolves/:name/memory/plan (F9a). Strict throughout; unknown fields are rejected.
 *
 * Every setting is shown with its value, default, where the value comes from and its live size and cost.
 * The settings map onto today's `memory.*` keys in wolf.yaml; `budget` is the pack's per-wolf budget bag
 * (pack.yaml `wolves.<name>.budget`, F5), shown here and written through the pack, never a second object.
 * `consolidate.send` and `promote.dailyPass` are shown but not patchable.
 */
import { z } from "zod";
import { pageSchema } from "./pagination.js";

const nn = z.number().int().nonnegative();

/** Same members as the `memory.consolidation.trigger` key (engine wolfconfig schema). */
/** Catalog providers whose models wolf.yaml `memory.model` may name: the memory runtime (engine applyWolfMemoryModel) runs only Anthropic models, and the hub refuses others. */
export const MEMORY_MODEL_PROVIDERS: readonly string[] = ["anthropic"];

export const MemoryTriggerSchema = z.enum(["threshold", "timer", "hybrid", "manual"]);
/** Same members as the orchestrator's `workLog` option (`memory.record.mode`). */
export const MemoryRecordModeSchema = z.enum(["append", "fold"]);
export const MemorySettingSourceSchema = z.enum(["default", "wolf.yaml", "pack"]);
export const MemoryCostStateSchema = z.enum(["ok", "pending"]);

/** What a setting weighs now: tokens and dollars on the next run; null when it has no size. */
export const MemorySettingLiveSchema = z.strictObject({
  tokens: z.number().nullable(),
  costUsd: z.number().nullable(),
  costState: MemoryCostStateSchema,
});

function setting<T extends z.ZodTypeAny>(value: T) {
  return z.strictObject({ value, default: value, source: MemorySettingSourceSchema, live: MemorySettingLiveSchema });
}

export const MemorySettingsViewSchema = z.strictObject({
  /** The wolf.yaml etag (also the `ETag` header): send it as `If-Match` on PATCH. In the body so the SDK keeps it. */
  etag: z.string().min(1),
  observe: setting(z.boolean()),
  consolidate: z.strictObject({
    trigger: setting(MemoryTriggerSchema),
    threshold: setting(nn),
    interval: setting(z.string().min(1)),
    poolTarget: setting(nn),
    maxTopics: setting(nn),
    /** Fixed: changed topics in full plus one index line per untouched topic. Not patchable. */
    send: setting(z.literal("changed+index")),
    timeoutMs: setting(nn).optional(),
  }),
  record: z.strictObject({ mode: setting(MemoryRecordModeSchema) }),
  promote: z.strictObject({
    auto: setting(z.boolean()),
    /** The once-per-UTC-day pass after an auto-consolidate. Read-only. */
    dailyPass: z.boolean(),
  }),
  extract: z.strictObject({ onThreadEnd: setting(z.boolean()) }),
  /** The pack's per-wolf budget (`wolves.<name>.budget`, F5's PackBudgetSchema; a bag here, F5 owns the shape), null when none is set. Read-only: written through PATCH /v1/wolves/:name. */
  budget: z.strictObject({ value: z.record(z.string(), z.unknown()).nullable(), source: z.literal("pack") }),
});
export type MemorySettingsView = z.infer<typeof MemorySettingsViewSchema>;

/** Values only, any subset. `send`, `dailyPass` and `budget` are absent: they are rejected as unknown fields. */
export const MemorySettingsPatchSchema = z.strictObject({
  observe: z.boolean().optional(),
  consolidate: z
    .strictObject({
      trigger: MemoryTriggerSchema.optional(),
      threshold: z.number().int().min(1).optional(),
      interval: z.string().min(1).optional(),
      poolTarget: z.number().int().min(0).optional(),
      maxTopics: z.number().int().min(1).optional(),
    })
    .optional(),
  record: z.strictObject({ mode: MemoryRecordModeSchema.optional() }).optional(),
  promote: z.strictObject({ auto: z.boolean().optional() }).optional(),
  extract: z.strictObject({ onThreadEnd: z.boolean().optional() }).optional(),
});
export type MemorySettingsPatch = z.infer<typeof MemorySettingsPatchSchema>;

/** PATCH answer: the new view, and when it takes effect (no hot reload). */
export const MemorySettingsUpdateSchema = MemorySettingsViewSchema.extend({ appliesOn: z.literal("restart") });
export type MemorySettingsUpdate = z.infer<typeof MemorySettingsUpdateSchema>;

export const MemoryPlanTopicSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string(),
  mode: z.enum(["full", "index"]),
  tokens: nn,
});
export type MemoryPlanTopic = z.infer<typeof MemoryPlanTopicSchema>;

/** GET memory/plan: what the next consolidation would send and cost. Calls no model, changes nothing. */
export const MemoryPlanSchema = z.strictObject({
  generatedAt: z.string().min(1),
  wolf: z.string().min(1),
  consolidate: z.strictObject({
    trigger: z.strictObject({
      mode: MemoryTriggerSchema,
      state: z.enum(["idle", "due", "running", "disabled"]),
      poolTokens: nn,
      threshold: nn,
      nextTimerAt: z.string().nullable(),
    }),
    input: z.strictObject({
      tokens: nn,
      templateTokens: nn,
      observationTokens: nn,
      fullTokens: nn,
      indexTokens: nn,
      /** `snapshot`: a last-run snapshot exists, so untouched topics go as index lines. `none`: first run, everything in full. */
      marker: z.enum(["snapshot", "none"]),
    }),
    cost: z.strictObject({ state: MemoryCostStateSchema, usd: z.number().nullable(), model: z.string().nullable() }),
    /** v1 page shape; the route takes `limit` and `cursor`. */
    topics: pageSchema(MemoryPlanTopicSchema),
    attemptsMax: nn,
  }),
  /** Reserved for the extract pass (F13). */
  extract: z.null(),
});
export type MemoryPlan = z.infer<typeof MemoryPlanSchema>;
