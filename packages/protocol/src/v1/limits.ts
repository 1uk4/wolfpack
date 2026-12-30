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
      }),
    )
    .max(32),
});
export type LimitReading = z.infer<typeof LimitReadingSchema>;
