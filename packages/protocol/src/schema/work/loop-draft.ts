import { z } from "zod";

/** Longest time cap a drafted loop may ask for (minutes). */
export const LOOP_DRAFT_MAX_MINUTES = 24 * 60;

const CurrentSchema = z
  .object({
    title: z.string().max(200).optional(),
    prompt: z.string().max(20_000).optional(),
    repeat: z.string().max(100).optional(),
    whenBusy: z.enum(["parallel", "wait"]).optional(),
    ifOffline: z.enum(["skip", "retry"]).optional(),
    durationMinutes: z.number().int().positive().optional(),
    dropAfterMinutes: z.number().int().positive().optional(),
  })
  .strict();

/** POST /v1/loops/draft: the owner's description of a loop, for the chosen wolf to turn into a prompt and settings. */
export const LoopDraftBodySchema = z
  .object({
    wolf: z.string().min(1).max(64),
    domain: z.string().min(1).max(64),
    description: z.string().trim().min(1).max(4000),
    /** The wizard's current values, when redrafting. */
    current: CurrentSchema.optional(),
  })
  .strict();
export type LoopDraftBody = z.infer<typeof LoopDraftBodySchema>;

/** The suggestion: nothing is saved. `repeat` is a 5-field cron in the pack time zone. */
export const LoopDraftResponseSchema = z
  .object({
    title: z.string().min(1).max(200),
    prompt: z.string().min(1).max(20_000),
    repeat: z.string().regex(/^\s*\S+(\s+\S+){4}\s*$/, "repeat must be a 5-field cron expression"),
    whenBusy: z.enum(["parallel", "wait"]),
    ifOffline: z.enum(["skip", "retry"]),
    durationMinutes: z.number().int().positive().max(LOOP_DRAFT_MAX_MINUTES),
    dropAfterMinutes: z.number().int().positive().optional(),
  })
  .strict();
export type LoopDraftResponse = z.infer<typeof LoopDraftResponseSchema>;

/** The wolfd route workerd's loop.draft command lands on: the hub's body minus the wolf. */
export const WolfLoopDraftBodySchema = LoopDraftBodySchema.omit({ wolf: true }).extend({
  /** Internal: the pack time zone (IANA) the cron is read in; the hub adds it, the public request does not carry it. */
  timezone: z.string().min(1).max(64).optional(),
});
