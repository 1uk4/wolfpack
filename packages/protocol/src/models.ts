import { z } from "zod";

/** One model a wolf or the composer can pick. `provider` is a provider id (providers.ts); `id` is the id that provider's API takes. */
export const ModelRowSchema = z.strictObject({
  provider: z.string().min(1),
  id: z.string().min(1),
  /** The name to show. */
  label: z.string().min(1),
  /** Tokens. Absent when unknown. */
  contextWindow: z.number().int().positive().optional(),
  /** True when the model costs nothing to call. */
  free: z.boolean().optional(),
  /** The model new wolves and threads start on. Exactly one row has it. */
  default: z.boolean().optional(),
});
export type ModelRow = z.infer<typeof ModelRowSchema>;

/** GET /v1/models: the hub's model catalog (work-wolfpack-H1bKCYW). `source` says where the list came from; today it is always the hub's built-in list. */
export const ModelCatalogSchema = z.strictObject({
  models: z.array(ModelRowSchema),
  source: z.enum(["builtin"]),
});
export type ModelCatalog = z.infer<typeof ModelCatalogSchema>;
