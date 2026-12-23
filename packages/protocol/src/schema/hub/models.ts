import { z } from "zod";

/**
 * One model a wolf or the composer can pick. `provider` is a provider id (providers.ts); `id` is the id that provider's API takes.
 * Readers are tolerant: console, desktop and hub deploy separately. An older hub sends no `kind` or `codingChat`, so `kind` defaults to "chat" (the only kind
 * it ever listed) and `codingChat` to `kind === "chat"`; unknown keys from a newer hub are stripped, never refused; a kind this reader does not know becomes "other" and the catalog drops that row (never offered in a picker). The hub still emits every field.
 */
export const ModelRowSchema = z
  .object({
    provider: z.string().min(1),
    id: z.string().min(1),
    /** The name to show. */
    label: z.string().min(1),
    /** Tokens. Absent when unknown. */
    contextWindow: z.number().int().positive().optional(),
    /** True when the model costs nothing to call. */
    free: z.boolean().optional(),
    /** What the model does. Only "chat" models can run a thread. */
    kind: z.enum(["chat", "speech", "embedding", "other"]).default("chat").catch("other"),
    /** True for a chat model that can drive a coding thread. Never true for speech or embedding. */
    codingChat: z.boolean().optional(),
    /** Whether the machine asked about (`?wolf=` or `?machine=`) can call it now: a key or a subscription transport. Absent when no machine was asked about. */
    reachable: z.boolean().optional(),
    /** Why `reachable` is false: no key on the machine, the engine cannot run this provider yet, or the machine is not known to the hub. */
    reason: z.enum(["no-key", "not-supported", "machine-unknown"]).optional(),
    /** A few words on what the model is for (shown in the picker). Absent when the hub has none. */
    hint: z.string().optional(),
    /** USD per million tokens (input, output), from the hub's default price table. Absent when the table has no rate for the model. */
    price: z.object({ input: z.number(), output: z.number() }).optional(),
    /** The provider's display name for the picker group ("Anthropic", or a plug-in's label). Absent: the reader derives one from `provider`. */
    providerLabel: z.string().optional(),
    /** Where the row comes from: the hub's built-in API list, or a plug-in a machine reports. Absent = built-in (older hub). A plug-in row is reachable only on the machine that reports it. */
    source: z.enum(["builtin", "plugin"]).optional(),
    /** The model new wolves and threads start on. Exactly one row has it. */
    default: z.boolean().optional(),
  })
  .transform((r) => ({ ...r, codingChat: r.kind === "chat" && (r.codingChat ?? true) }));
export type ModelRow = z.infer<typeof ModelRowSchema>;

/**
 * One model a plug-in lists for a provider it registers (plug-in `catalog()` export). Field names and meaning follow ModelRow: `price` is USD per
 * million tokens (input, output); `contextWindow` is tokens. Caps (4 providers x 32 models, id 96, label 64, hint 120) keep a maximal inventory entry near 50 KB, well under the 64 KB link frame limit that applies until the hub accepts the hello (8 MB after).
 */
export const PluginModelRowSchema = z.object({
  id: z.string().min(1).max(96),
  label: z.string().min(1).max(64),
  hint: z.string().max(120).optional(),
  contextWindow: z.number().int().positive().optional(),
  price: z.object({ input: z.number().nonnegative(), output: z.number().nonnegative() }).optional(),
});
export type PluginModelRow = z.infer<typeof PluginModelRowSchema>;

/** A provider a plug-in registers, as it wants it listed in the model picker. `provider` is one of the plug-in's manifest `providers`. */
export const PluginCatalogProviderSchema = z.object({
  provider: z.string().min(1).max(64),
  label: z.string().min(1).max(64),
  models: z.array(PluginModelRowSchema).max(32),
});
export type PluginCatalogProvider = z.infer<typeof PluginCatalogProviderSchema>;

/** GET /v1/models: the hub's model catalog (work-wolfpack-H1bKCYW). `source` says where the list came from; today it is always the hub's built-in list. */
export const ModelCatalogSchema = z.object({
  models: z.array(ModelRowSchema).transform((rows) => rows.filter((r) => r.kind !== "other")),
  source: z.enum(["builtin"]),
});
/** Query of GET /v1/models: name the wolf (its machine and transport are looked up) or the machine to get `reachable` per row. */
/** Unknown query keys (a cache-buster) are stripped, not refused. */
export const ModelCatalogQuerySchema = z.object({ wolf: z.string().min(1).max(64).optional(), machine: z.string().min(1).max(128).optional() });
export type ModelCatalogQuery = z.infer<typeof ModelCatalogQuerySchema>;
export type ModelCatalog = z.infer<typeof ModelCatalogSchema>;
