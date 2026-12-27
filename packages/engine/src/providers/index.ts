/**
 * Provider factory map: pi provider id → factory. To add a provider (e.g. OpenRouter) add one entry here and name it
 * in a tier's `provider` in models.json / config.yaml; see README.md in this directory.
 */
import { anthropicFactory, anthropicLookupModels } from "./anthropic.js";
import type { ProviderFactory } from "./types.js";

export type { ProviderContext, ProviderFactory, ProviderHandle } from "./types.js";
export { guardProviderStreams } from "./guard.js";
export { lookupOnlyProvider } from "./lookup.js";

/** The one provider registry: the built-ins below register into it, and so do plug-ins (plugins.ts). */
export const PROVIDER_FACTORIES: Record<string, ProviderFactory> = {};

/** Register a provider factory under a pi provider id. A clash with a built-in or another plug-in is an error. */
export function registerProviderFactory(id: string, factory: ProviderFactory, lookupModels?: (typeof LOOKUP_MODELS)[string]): void {
  if (Object.hasOwn(PROVIDER_FACTORIES, id)) throw new Error(`model provider "${id}" is already registered`);
  PROVIDER_FACTORIES[id] = factory;
  if (lookupModels) LOOKUP_MODELS[id] = lookupModels;
}

/** Undo a registerProviderFactory (a refused plug-in's rollback). */
export function unregisterProviderFactory(id: string): void {
  delete PROVIDER_FACTORIES[id];
  delete LOOKUP_MODELS[id];
}

export const hasProviderFactory = (id: string): boolean => Object.hasOwn(PROVIDER_FACTORIES, id);

/**
 * Optional per provider: its model list WITHOUT starting it. A den may hold stored refs to a provider this wolf's
 * tiers do not use (rollback, a VPS den); such providers are registered lookup-only from this list.
 */
export const LOOKUP_MODELS: Record<string, (ctx: { cwd: string; env: NodeJS.ProcessEnv }) => readonly any[]> = {
  anthropic: anthropicLookupModels,
};

registerProviderFactory("anthropic", anthropicFactory);
