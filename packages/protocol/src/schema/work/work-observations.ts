/**
 * Work observations on the hub (F7-8). A wolf pushes the tagged observations it has pooled for an item; the hub keeps them, capped per item,
 * until the graduation job reads them. `work` is the tag: an observation without one (or tagged for another item) is refused.
 */
import { z } from "zod";

/** Default cap of stored observations per item. The hub takes it from `HubOptions.workObservationsCap`; past it the oldest are dropped. */
export const WORK_OBSERVATIONS_CAP_DEFAULT = 200;
/** One POST carries at most this many observations. */
export const WORK_OBSERVATIONS_POST_MAX = 100;

export const WorkObservationSchema = z.object({
  id: z.string().min(1).max(200),
  content: z.string().min(1).max(8000),
  timestamp: z.string().max(40).optional(),
  /** The tag. Optional in the schema so the hub can refuse an untagged observation with its own typed code (`details.code: "untagged_observation"`). */
  work: z.string().max(100).optional(),
  feature: z.string().max(100).optional(),
});
export type WorkObservation = z.infer<typeof WorkObservationSchema>;

export const PostWorkObservationsBodySchema = z.object({
  observations: z.array(WorkObservationSchema).min(1).max(WORK_OBSERVATIONS_POST_MAX),
  /** How many tagged observations for this item the wolf still holds after this push (the hub shows it in a warning when the wolf is offline later). */
  pending: z.number().int().min(0).optional(),
});
export type PostWorkObservationsBody = z.infer<typeof PostWorkObservationsBodySchema>;

export const PostWorkObservationsResponseSchema = z.object({
  accepted: z.number().int(),
  /** Already stored under the same id (skipped). */
  duplicates: z.number().int(),
  /** Oldest observations dropped to stay under the cap. */
  dropped: z.number().int(),
  stored: z.number().int(),
});
export type PostWorkObservationsResponse = z.infer<typeof PostWorkObservationsResponseSchema>;

export const WorkObservationsResponseSchema = z.object({
  observations: z.array(WorkObservationSchema),
  /** The wolf's last reported pool size for this item; null before its first push. */
  pending: z.number().int().nullable(),
});
export type WorkObservationsResponse = z.infer<typeof WorkObservationsResponseSchema>;

export const FLUSH_WARNING_CODES = ["wolf_offline", "flush_timeout", "flush_unsupported", "flush_failed", "no_assignee"] as const;
export const FlushWarningSchema = z.object({ code: z.enum(FLUSH_WARNING_CODES), message: z.string(), pending: z.number().int().nullable() });
export type FlushWarning = z.infer<typeof FlushWarningSchema>;
/** `POST /v1/work/:id/observations/flush`: ask the assignee's machine to push its pool now. 200 even with a warning; the stored set is whatever the hub has. */
export const FlushWorkObservationsResponseSchema = z.object({
  flushed: z.number().int(),
  stored: z.number().int(),
  warning: FlushWarningSchema.optional(),
});
export type FlushWorkObservationsResponse = z.infer<typeof FlushWorkObservationsResponseSchema>;

/** wolfd side of the flush (`POST /v1/wolves/:name/work/observations/flush`, called by workerd for the `observations.flush` command): push this item's pooled tagged observations to the hub. */
export const WolfFlushObservationsBodySchema = z.object({ workId: z.string().min(1).max(100) });
export const WolfFlushObservationsResponseSchema = z.object({ pushed: z.number().int(), pending: z.number().int() });
export type WolfFlushObservationsResponse = z.infer<typeof WolfFlushObservationsResponseSchema>;

/**
 * wolfd side of the busy check (`POST /v1/wolves/:name/work/graduation/busy`, called by workerd for the `graduation.busy` link command, F7-9): is the wolf's
 * live feature thread on this item running a turn or holding a running sub-agent? `reason` is a short phrase when busy.
 */
export const WolfGraduationBusyBodySchema = z.object({ workId: z.string().min(1).max(100) });
export const WolfGraduationBusyResponseSchema = z.object({ busy: z.boolean(), reason: z.string().optional() });
export type WolfGraduationBusyResponse = z.infer<typeof WolfGraduationBusyResponseSchema>;

/**
 * wolfd side of the deferred promote (`POST /v1/wolves/:name/work/graduation/promote`, called by workerd for the `graduation.promote` link command, F9d, decision 0088):
 * the item graduated; run the wolf's promote pass for it once. `status`: `started` (this call ran or began it), `already` (an earlier call or the live event did; nothing runs again),
 * `failed` (it could not start; the graduation stands, the wolf records the item as handled and keeps `error`). Every status is an ack: the hub clears its marker.
 */
export const WolfGraduationPromoteBodySchema = z.object({ workId: z.string().min(1).max(100) });
export const WolfGraduationPromoteResponseSchema = z.object({ status: z.enum(["started", "already", "failed"]), error: z.string().optional() });
export type WolfGraduationPromoteResponse = z.infer<typeof WolfGraduationPromoteResponseSchema>;
