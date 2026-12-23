import { readLedger, type UsageEvent } from "@wolfpack/usage";

/**
 * Each wolf's tokens over the last 24 hours, from this machine's usage ledger, for the Pack panel (work-wolfpack-UlWjuV0). Rolling,
 * not since midnight (owner decision 23 Dec): no time zone to agree on. wolfds append to the ledger at each turn boundary, so the
 * figure trails a reply by one turn at most. The ledger is re-read at most every `minIntervalMs`; a read that fails keeps the last totals.
 */

/** input + output tokens and the dollars of the calls that carry a cost (API spend, or the API equivalent on a subscription). */
interface WolfTokens {
  input: number;
  output: number;
  /** Absent when no call in the window had a cost. */
  usd?: number;
}

export interface WolfTokensOptions {
  ledgerDir: string;
  now?: () => number;
  read?: (dir: string, since: Date) => UsageEvent[];
  minIntervalMs?: number;
}

const DAY_MS = 24 * 3_600_000;

export function createWolfTokens(o: WolfTokensOptions): { totals(): Map<string, WolfTokens> } {
  const now = o.now ?? Date.now;
  const read = o.read ?? readLedger;
  const every = o.minIntervalMs ?? 15_000;
  let last: { at: number; totals: Map<string, WolfTokens> } | undefined;
  return {
    totals() {
      const t = now();
      if (last && t - last.at < every) return last.totals;
      const since = t - DAY_MS;
      try {
        const sums = new Map<string, { input: number; output: number; usd: number; priced: boolean }>();
        for (const e of read(o.ledgerDir, new Date(since))) {
          const at = Date.parse(e.ts);
          if (!(at > since && at <= t)) continue;
          const s = sums.get(e.wolf) ?? { input: 0, output: 0, usd: 0, priced: false };
          s.input += e.input;
          s.output += e.output;
          if (typeof e.costUsd === "number" && Number.isFinite(e.costUsd)) {
            s.usd += e.costUsd;
            s.priced = true;
          }
          sums.set(e.wolf, s);
        }
        const totals = new Map<string, WolfTokens>();
        for (const [wolf, s] of sums) totals.set(wolf, { input: s.input, output: s.output, ...(s.priced ? { usd: Math.round(s.usd * 100) / 100 } : {}) });
        last = { at: t, totals };
      } catch {
        last = { at: t, totals: last?.totals ?? new Map() };
      }
      return last.totals;
    },
  };
}
