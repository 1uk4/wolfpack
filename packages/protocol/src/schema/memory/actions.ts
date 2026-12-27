import { z } from "zod";

// ------------------------------------------------------- memory actions

/** Result of `POST /v1/wolves/:name/memory/consolidate`: counts only, never observation text or topic bodies. */
export const ConsolidateResponseSchema = z.object({
  observationsProcessed: z.number().int().nonnegative(),
  topicsCreated: z.number().int().nonnegative(),
  topicsMerged: z.number().int().nonnegative(),
  topicsSkipped: z.number().int().nonnegative(),
  claimsSubmitted: z.number().int().nonnegative(),
  /** Work Records rewritten from tagged observations. */
  recordsWritten: z.number().int().nonnegative().optional(),
  /** Tagged observations left in the pool (the Work API or model was unavailable). */
  observationsPending: z.number().int().nonnegative().optional(),
  /** Earliest next attempt (ms epoch) of a Record group that is backing off. */
  retryAt: z.number().optional(),
  /** Ids of the session topics created or merged by this run. */
  topicIds: z.array(z.string()),
});
export type ConsolidateResponse = z.infer<typeof ConsolidateResponseSchema>;

/**
 * 202 answer of `POST .../memory/consolidate`: the consolidation runs in the background; its outcome arrives as a
 * `consolidate_finished` MemoryEvent with this `jobId` (and as `lastConsolidate` in the memory status).
 */
export const ConsolidateStartedResponseSchema = z.object({ jobId: z.string() });
export type ConsolidateStartedResponse = z.infer<typeof ConsolidateStartedResponseSchema>;
/** Old wolfds answer 200 with the counts; new ones 202 with the job. */
export const ConsolidateAnswerSchema = z.union([ConsolidateResponseSchema, ConsolidateStartedResponseSchema]);
export type ConsolidateAnswer = z.infer<typeof ConsolidateAnswerSchema>;

/**
 * Result of `POST /v1/wolves/:name/memory/promote`. The job runs in the background; its outcome is reported as
 * `promote_finished` / `promote_failed` MemoryEvents carrying the same `jobId`. `already_running` (HTTP 409) names
 * the job in flight and starts nothing (HTTP 202 as well: every non-2xx is an ErrorEnvelope).
 */
/** Optional `POST .../memory/promote` body: promote only these session topics. No body or no ids: every topic. */
export const PromoteBodySchema = z.object({ ids: z.array(z.string().min(1)).max(200).optional() });
export type PromoteBody = z.infer<typeof PromoteBodySchema>;
export const PromoteResponseSchema = z.object({
  jobId: z.string(),
  status: z.enum(["started", "already_running"]),
});
export type PromoteResponse = z.infer<typeof PromoteResponseSchema>;
