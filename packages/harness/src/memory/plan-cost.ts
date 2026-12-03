import { billingFor, priceEvent } from "@wolfpack/engine";

export interface PlanCost {
  state: "ok" | "pending";
  usd: number | null;
  model: string | null;
}

/**
 * The input-side cost of one consolidation call: `inTokens` priced at the model's input rate, through the engine's
 * `usage/pricing.ts` (the catalog the usage ledger prices with). The reply's size is unknown before the call, so output
 * tokens are not included: this is a lower bound, input only (ADR 0022). F10's `estimate()` can replace the body later.
 * `provider` is the engine provider of the consolidate tier ("anthropic", "claude-agent-sdk", ...): subscription
 * providers price at the API-equivalent rate, as the ledger does. An unpriced model answers `pending`, never 0.
 */
export function costOf(model: string, inTokens: number, provider = "anthropic"): PlanCost {
  const priced = priceEvent({
    ts: "1970-01-01T00:00:00.000Z",
    wolf: "plan",
    source: "engine",
    use: "step:consolidate",
    provider,
    billing: billingFor(provider),
    model,
    input: inTokens,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
  });
  if (priced.costSource === "unknown" || priced.costUsd === undefined) return { state: "pending", usd: null, model };
  return { state: "ok", usd: priced.costUsd, model };
}
