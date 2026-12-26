/**
 * Cost range for a planned call: price the low and high token counts with the
 * same pricer the ledger uses. Pure; no callers yet (memory and KB plans).
 */
import type { PriceTable } from "./price-table.js";
import { priceEvent } from "./pricing.js";
import type { UsageBilling } from "./usage-log.js";

export interface TokenRange {
  low: number;
  high: number;
}

export interface EstimateInput {
  provider: string;
  model: string;
  /** Default `api`. Subscription calls price as their API-equivalent. */
  billing?: UsageBilling;
  input: TokenRange;
  output: TokenRange;
  cacheRead?: TokenRange;
  cacheWrite?: TokenRange;
  /** Pack-level price override (see loadPriceOverride). */
  override?: PriceTable;
}

export interface CostEstimate {
  /** USD at the low end of the token range. */
  low: number;
  /** USD at the high end. */
  high: number;
  /** True when the model is not in the price catalog; low and high are then 0, not a price. */
  unpriced?: true;
}

const ZERO: TokenRange = { low: 0, high: 0 };

export function estimate(e: EstimateInput): CostEstimate {
  const at = (end: "low" | "high") =>
    priceEvent(
      {
        ts: "",
        wolf: "",
        source: "engine",
        use: "estimate",
        provider: e.provider,
        billing: e.billing ?? "api",
        model: e.model,
        input: e.input[end],
        output: e.output[end],
        cacheRead: (e.cacheRead ?? ZERO)[end],
        cacheWrite: (e.cacheWrite ?? ZERO)[end],
      },
      undefined,
      undefined,
      e.override,
    );
  const low = at("low");
  const high = at("high");
  if (low.costUsd === undefined || high.costUsd === undefined) return { low: 0, high: 0, unpriced: true };
  return { low: low.costUsd, high: high.costUsd };
}
