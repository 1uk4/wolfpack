// LEGACY compat, the only place that folds provider ids. Today's subscription hosts run the Anthropic models on a built-in subscription
// provider id and store thread picks and tier saves as the catalog's "anthropic". Work-wolfpack-hvrOY4K (the subscription strip task) removes this file and its callers.
const LEGACY_SUBSCRIPTION_PROVIDERS: ReadonlySet<string> = new Set(["claude-stateless", "claude-bridge"]);

/** The catalog provider a legacy subscription provider id lists its models under; any other id is returned unchanged. */
export const legacyCatalogProvider = (provider: string): string => (LEGACY_SUBSCRIPTION_PROVIDERS.has(provider) ? "anthropic" : provider);

/** True when a stored pick under `picked` should run on `tierProvider`: the same provider, or the legacy fold (a catalog "anthropic" pick on a legacy subscription tier). */
export const legacyPickRunsOnTier = (picked: string, tierProvider: string): boolean =>
  picked === tierProvider || (LEGACY_SUBSCRIPTION_PROVIDERS.has(tierProvider) && picked === legacyCatalogProvider(tierProvider));
