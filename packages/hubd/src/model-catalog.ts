// The hub's model catalog for GET /v1/models. A short hand-kept list per provider: static data, no I/O, so it can never stall the event loop.
// Add a model by adding a row. Exactly one row carries `default`.
import type { ModelCatalog } from "@wolfpack/protocol";

const ONE_M = 1_000_000;

export const BUILTIN_MODELS: ModelCatalog["models"] = [
  { provider: "anthropic", id: "claude-opus-5-5", label: "Claude Opus 5.5", contextWindow: ONE_M },
  { provider: "anthropic", id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", contextWindow: ONE_M, default: true },
  { provider: "anthropic", id: "claude-haiku-5-5", label: "Claude Haiku 5.5", contextWindow: ONE_M },
  { provider: "anthropic", id: "claude-opus-4-6", label: "Claude Opus 4.6", contextWindow: 200_000 },
  { provider: "anthropic", id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", contextWindow: 200_000 },
  { provider: "anthropic", id: "claude-haiku-4-5", label: "Claude Haiku 4.5", contextWindow: 200_000 },
];

/** The catalog the route serves. A function so a dynamic source can be added later without changing the route. */
export function modelCatalog(): ModelCatalog {
  return { models: BUILTIN_MODELS, source: "builtin" };
}
