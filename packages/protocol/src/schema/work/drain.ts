import { z } from "zod";

export const DrainRequestSchema = z
  .object({
    id: z.string().min(1).max(100),
    hold: z.enum(["loops", "all"]),
    leaseSeconds: z.number().int().min(10).max(900),
    limitSeconds: z.number().int().min(1).max(86_400).optional(),
  })
  .strict();
export type DrainRequest = z.infer<typeof DrainRequestSchema>;

export const DrainWaitSchema = z
  .object({
    kind: z.enum(["command", "tool", "model", "loop"]),
    what: z.string().optional(),
    title: z.string().optional(),
    subagent: z.literal(true).optional(),
  })
  .strict();
export type DrainWait = z.infer<typeof DrainWaitSchema>;

export const DrainStatusSchema = z.union([
  z.object({ draining: z.literal(false) }).strict(),
  z
    .object({
      draining: z.literal(true),
      id: z.string(),
      hold: DrainRequestSchema.shape.hold,
      state: z.enum(["waiting", "drained", "timed-out"]),
      deadline: z.number().int(),
      waiting: z.array(DrainWaitSchema),
      held: z.number().int(),
    })
    .strict(),
]);
export type DrainStatus = z.infer<typeof DrainStatusSchema>;
