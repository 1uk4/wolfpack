import { z } from "zod";
import { BlockSchema } from "./statement.js";

const ModeSchema = z.enum(["off", "ask", "allow"]);

export const ListSchema = z.object({
  ok: z.literal(true),
  stateHash: z.string(),
  blocks: z.array(BlockSchema),
  users: z.array(z.string()),
  changes: z.array(
    z.object({
      changeId: z.string(),
      statement: z.string(),
      sha256: z.string(),
      connection: z.object({ kind: z.string(), address: z.string(), header: z.string(), privateOrigin: z.string().optional() }).optional(),
      tools: z.array(z.object({ tool: z.string(), mode: ModeSchema, definition: z.string().optional(), blocked: z.boolean() })).optional(),
      released: z.array(z.object({ user: z.string(), service: z.string(), tool: z.string(), mode: ModeSchema.exclude(["off"]) })).optional(),
      marked: z.boolean().optional(),
    }),
  ),
  marked: z
    .array(
      z.object({
        user: z.string(),
        service: z.string(),
        address: z.string(),
        alsoUsedBy: z.array(z.object({ user: z.string(), service: z.string(), changeId: z.string().optional(), moved: z.boolean().optional() })),
      }),
    )
    .optional(),
});
export type List = z.infer<typeof ListSchema>;
