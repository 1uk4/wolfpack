import { legacyPickRunsOnTier } from "@wolfpack/protocol";
import { pluginCatalog } from "@wolfpack/engine/plugins";
import { getModels } from "@earendil-works/pi-ai/compat";

/** True when this wolf's engine has the provider: a loaded plug-in registers it, or pi lists models for it. */
export const providerRegistered = (provider: string): boolean => {
  if (pluginCatalog().some((c) => c.provider === provider)) return true;
  try {
    return (getModels(provider as never) as unknown[]).length > 0;
  } catch {
    return false;
  }
};

/**
 * The model a thread's turns run on (work-wolfpack-PvM7TYz): the thread's stored pick when it can run on the wolf's own
 * provider, else the tier's model. Pure; wolfd calls it on boot/resume, on a tier change and after a model PUT.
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
