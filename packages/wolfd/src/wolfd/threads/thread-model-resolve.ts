import { legacyPickRunsOnTier } from "@wolfpack/protocol";
import { pluginCatalog } from "@wolfpack/engine/plugins";
import type { ThreadTier } from "@wolfpack/protocol";

/** Each tier's provider for a wolf: the one source for both the boot path (run.ts) and the settings view (settings-ops.ts). */
export const tierProviderMap = (resolve: (tier: ThreadTier) => { provider: string }): Record<ThreadTier, string> => ({
  main: resolve("main").provider,
  smart: resolve("smart").provider,
  fast: resolve("fast").provider,
});

/** The distinct providers a wolf's tiers use: what `providerRegistered` takes as `inUse`. */
export const providersInUse = (tierProviders: Partial<Record<ThreadTier, string>> | undefined): string[] => [...new Set(Object.values(tierProviders ?? {}))];

/**
 * The providers this wolf can actually run: those its model registry was built with (`inUse`, the tiers' providers) plus the loaded plug-in
 * providers (`loaded`, read from the plug-in loader unless given). A provider with no key or plug-in here (a stored `openai` pick) is not registered.
 */
export const providerRegistered = (inUse: Iterable<string>, loaded: readonly { provider: string }[] = pluginCatalog()): ((provider: string) => boolean) => {
  const ok = new Set<string>([...inUse, ...loaded.map((c) => c.provider)]);
  return (provider) => ok.has(provider);
};

/**
 * The model a thread's turns run on (work-wolfpack-PvM7TYz): the thread's stored pick when it can run on the wolf's own
 * provider, else the tier's model. No I/O (the registered-provider check is injected); wolfd calls it on boot/resume, on a tier change and after a model PUT.
 */
export interface TierTarget {
  provider: string;
  modelId: string;
  thinking?: string | undefined;
}
export interface EffectiveThreadModel {
  model: { provider: string; modelId: string };
  thinkingLevel: string | null;
  /** True when a stored model was set but could not be used (different provider): the tier's model runs instead. */
  fallback: boolean;
}

/**
 * A stored pick is honoured when its provider is the tier's own or is registered on this wolf (`registered`); the model then runs on the picked
 * provider. Otherwise the tier's model runs and `fallback` is set. The same model id under two providers stays distinct. A pick stored before the
 * provider was part of the choice, or under a built-in engine provider id, resolves by the same rule: its provider is the tier's own or registered; the one legacy fold lives in @wolfpack/protocol.
 */
export function effectiveThreadModel(input: {
  stored: { provider: string; id: string } | null | undefined;
  tier: TierTarget;
  registered: (provider: string) => boolean;
}): EffectiveThreadModel {
  const { stored, tier, registered } = input;
  const base = { model: { provider: tier.provider, modelId: tier.modelId }, thinkingLevel: tier.thinking ?? null };
  if (!stored) return { ...base, fallback: false };
  // LEGACY (removed with work-wolfpack-hvrOY4K): a catalog "anthropic" pick on a legacy subscription tier runs on the tier's provider, as before.
  if (legacyPickRunsOnTier(stored.provider, tier.provider)) return { ...base, model: { provider: tier.provider, modelId: stored.id }, fallback: false };
  if (!registered(stored.provider)) return { ...base, fallback: true };
  return { ...base, model: { provider: stored.provider, modelId: stored.id }, fallback: false };
}
