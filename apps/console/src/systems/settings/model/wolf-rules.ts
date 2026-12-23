import { legacyCatalogProvider } from "@wolfpack/protocol";
// Wolf model rules (pure). The hub enforces them too; the client checks as a convenience.
export interface CatalogLike {
  models: readonly { provider: string; id: string }[];
}

/** Memory uses an Anthropic model from the catalog. A null clear is fine. */
export function checkMemoryModel(modelId: string | null, catalog: CatalogLike): string | null {
  if (modelId === null) return null;
  return catalog.models.some((m) => m.provider === "anthropic" && m.id === modelId) ? null : "Memory can only use an Anthropic model from the catalog";
}

/** A tier's model belongs to that tier's provider; the provider must be in the catalog. A null clear is fine. */
export function checkTierModel(provider: string, modelId: string | null, catalog: CatalogLike): string | null {
  if (modelId === null) return null;
  const p = legacyCatalogProvider(provider); // LEGACY: removed with work-wolfpack-hvrOY4K
  if (!catalog.models.some((m) => m.provider === p)) return `provider ${provider} is not in the catalog`;
  return catalog.models.some((m) => m.provider === p && m.id === modelId) ? null : `${modelId} is not a ${provider} model in the catalog`;
}
