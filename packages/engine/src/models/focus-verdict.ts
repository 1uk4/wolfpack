import { z } from "zod";

/** The focus classifier's reply (wolfd classifier-model.ts): lives here because engine calls take the engine's zod. */
export const FocusVerdictReply = z.object({
  verdict: z.enum(["stay", "switch", "scope"]),
  item: z.string().optional(),
  title: z.string().optional(),
  body: z.string().optional(),
});
