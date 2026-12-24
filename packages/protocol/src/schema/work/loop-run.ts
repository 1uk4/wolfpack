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

/** Body of the wolfd route workerd's loop.run command lands on. */
export const WolfLoopRunBodySchema = z
  .object({ workId: z.string().min(1).max(100), runId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/), whenBusy: z.enum(["parallel", "wait"]) })
  .strict();
/** wolfd's answer: the run started in its own thread, or why not (the loop.run reply data). */
export const WolfLoopRunResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("started"), threadId: z.string() }),
  z.object({ status: z.literal("busy") }),
  z.object({ status: z.literal("already_running") }),
  z.object({ status: z.literal("unavailable"), reason: z.string() }),
]);
export type WolfLoopRunResponse = z.infer<typeof WolfLoopRunResponseSchema>;
