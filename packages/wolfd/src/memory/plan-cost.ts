import { estimate, type PriceTable } from "@wolfpack/usage";

export interface PlanCost {
  state: "ok" | "pending";
  usd: number | null;
  model: string | null;
}

/**
 * The input-side cost of one consolidation call: `inTokens` priced at the model's input rate through `estimate()`
 * from `@wolfpack/usage` (the pricer the usage ledger uses). The reply's size is unknown before the call, so output
 * tokens are 0: this is a lower bound, input only (ADR 0022). `provider` is the engine provider of the consolidate
 * tier ("anthropic", "claude-agent-sdk", ...): subscription providers price at the API-equivalent rate, as the ledger
 * does. `override` is the pack's `usage.prices` (none: the shipped prices). An unpriced model answers `pending`, never 0.
 */
export function costOf(model: string, inTokens: number, provider = "anthropic", override?: PriceTable): PlanCost {
  const zero = { low: 0, high: 0 };
  const est = estimate({ provider, model, input: { low: inTokens, high: inTokens }, output: zero, ...(override ? { override } : {}) });
  if (est.unpriced) return { state: "pending", usd: null, model };
  return { state: "ok", usd: est.low, model };
}
