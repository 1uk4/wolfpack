import { z } from "zod";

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
