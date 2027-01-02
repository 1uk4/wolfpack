/** Plan limits: what a provider plug-in's `limits()` reports (docs/plugins-design.md §2.1). */
import { z } from "zod";

const Name = z.string().min(1).max(200);
const Iso = z.string().datetime({ offset: true });

export const LimitReadingSchema = z.object({
  provider: Name,
  providerLabel: Name,
  /** Opaque id that tells two accounts apart. An "@" is refused so an email never gets through. */
  account: Name.refine((v) => !v.includes("@"), "must be opaque, not an email").optional(),
  plan: Name.nullable(),
  status: z.enum(["ok", "unavailable"]),
  readAt: Iso,
  limits: z
    .array(
      z.object({
        id: Name,
        label: Name,
        usedPercent: z.number().min(0).max(100).nullable(),
        startsAt: Iso.nullable(),
        resetsAt: Iso.nullable(),
        justReset: z.boolean().optional(),
        resetAt: Iso.optional(),
      }),
    )
    .max(32),
});
export type LimitReading = z.infer<typeof LimitReadingSchema>;

export const MAX_LIMIT_READINGS = 32;

/** POST /v1/limits: all of one machine's current readings; a post replaces the machine's previous ones. */
export const LimitsPostBodySchema = z.object({ machine: Name, readings: z.array(LimitReadingSchema).max(MAX_LIMIT_READINGS) }).strict();
export type LimitsPostBody = z.infer<typeof LimitsPostBodySchema>;
export const LimitsPostAckSchema = z.object({ readings: z.number().int().nonnegative() }).strict();

/** One provider account across all machines. `key` names the entry without saying which account it is. */
export const LimitEntrySchema = LimitReadingSchema.omit({ account: true })
  .extend({ key: z.string().min(1) })
  .strict();
export type LimitEntry = z.infer<typeof LimitEntrySchema>;
/** GET /v1/limits. No entries: no machine has reported a provider. */
export const LimitsViewSchema = z.object({ entries: z.array(LimitEntrySchema) }).strict();
export type LimitsView = z.infer<typeof LimitsViewSchema>;
