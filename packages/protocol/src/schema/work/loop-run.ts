import { z } from "zod";
import { LoopBlockSchema } from "./work-writes.js";

/** One run of a loop (API contract of the loops engine; the console reads it from GET /v1/loops and the loop.run.* events). */
export const LoopRunSchema = z
  .object({
    runId: z.string().min(1),
    threadId: z.string().min(1).optional(),
    wolf: z.string().min(1),
    status: z.enum(["running", "waiting", "ok", "failed", "skipped"]),
    reason: z.enum(["busy", "offline"]).optional(),
    startedAt: z.string().datetime({ offset: true }).optional(),
    endedAt: z.string().datetime({ offset: true }).optional(),
    dropsAt: z.string().datetime({ offset: true }).optional(),
    summary: z.string().max(140).optional(),
  })
  .strict();
export type LoopRun = z.infer<typeof LoopRunSchema>;

/** wolfd -> hub: how a run ended. */
export const LoopRunResultBodySchema = z.object({ status: z.enum(["ok", "failed"]), summary: z.string().max(140) }).strict();
export type LoopRunResultBody = z.infer<typeof LoopRunResultBodySchema>;

/** One loop as the Loops view lists it (GET /v1/loops). */
export const LoopListItemSchema = z
  .object({
    id: z.string().min(1),
    title: z.string(),
    domain: z.string().min(1),
    wolf: z.string().nullable(),
    loop: LoopBlockSchema,
    capMinutes: z.number().int(),
    prompt: z.string(),
    nextRunAt: z.string().datetime({ offset: true }).nullable(),
    current: LoopRunSchema.optional(),
    runs7d: z.object({ ok: z.number().int(), failed: z.number().int(), skipped: z.number().int() }).strict(),
  })
  .strict();
export type LoopListItem = z.infer<typeof LoopListItemSchema>;

/** GET /v1/loops: the owner's time zone (schedules are read in it) and the loops. */
export const LoopsResponseSchema = z.object({ timezone: z.string(), items: z.array(LoopListItemSchema) }).strict();
export type LoopsResponse = z.infer<typeof LoopsResponseSchema>;
