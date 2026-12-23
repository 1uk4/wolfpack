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

// Catalog providers and the wolf's engine providers that reach the same models (Claude subscription or API key).
const FAMILY: Record<string, string> = {
  anthropic: "anthropic",
  "claude-stateless": "anthropic",
  "claude-agent-sdk": "anthropic",
  "pi-claude-bridge": "anthropic",
};
const family = (p: string): string => FAMILY[p] ?? p;

export function effectiveThreadModel(input: { stored: { provider: string; id: string } | null | undefined; tier: TierTarget }): EffectiveThreadModel {
  const { stored, tier } = input;
  const base = { model: { provider: tier.provider, modelId: tier.modelId }, thinkingLevel: tier.thinking ?? null };
  if (!stored) return { ...base, fallback: false };
  if (family(stored.provider) !== family(tier.provider)) return { ...base, fallback: true };
  return { ...base, model: { provider: tier.provider, modelId: stored.id }, fallback: false };
}
