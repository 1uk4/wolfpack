import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseUsageEvent, type PriceTable, type UsageEvent } from "@wolfpack/usage";

/**
 * Each wolf's tokens over the last 24 hours, from this machine's usage ledger, for the Pack panel (work-wolfpack-UlWjuV0). Rolling,
 * not since midnight (owner decision 23 Dec): no time zone to agree on. wolfds append to the ledger at each turn boundary, so the
 * figure trails a reply by one turn at most. `totals()` returns the cached figures at once; the ledger is re-read in the background (async, one read in flight) at most every `minIntervalMs`, so a slow disk never delays a presence report. A read that fails keeps the last totals.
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
  /** The pack's usage.prices, for restated rows. */
  priceOverride?: PriceTable;
  now?: () => number;
  read?: (dir: string, since: Date, override?: PriceTable) => Promise<UsageEvent[]>;
  minIntervalMs?: number;
  /** A read still running after this long is given up on, so refreshes resume (default 30 s). */
  readTimeoutMs?: number;
}

/** Async twin of readLedger (packages/usage): the month files from `since` on, a torn line skipped. */
async function readLedgerAsync(dir: string, since: Date, override?: PriceTable): Promise<UsageEvent[]> {
  const fromMonth = since.toISOString().slice(0, 7);
  const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => /^\d{4}-\d{2}\.jsonl$/.test(f) && f.slice(0, 7) >= fromMonth).sort();
  const out: UsageEvent[] = [];
  for (const f of files) {
    for (const line of (await readFile(join(dir, f), "utf8")).split("\n")) {
      if (!line.trim()) continue;
      try {
        const e = parseUsageEvent(JSON.parse(line), override);
        if (e && Date.parse(e.ts) > since.getTime()) out.push(e); // older than the window: not kept
      } catch {
        /* a torn line */
      }
    }
  }
  return out;
}

const DAY_MS = 24 * 3_600_000;

export function createWolfTokens(o: WolfTokensOptions): { totals(): Map<string, WolfTokens> } {
  const now = o.now ?? Date.now;
  const read = o.read ?? readLedgerAsync;
  const every = o.minIntervalMs ?? 15_000;
  let totals = new Map<string, WolfTokens>();
  let startedAt: number | undefined;
  const timeoutMs = o.readTimeoutMs ?? 30_000;
  let inFlight = false;
  async function refresh(t: number): Promise<void> {
    const since = t - DAY_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const events = await Promise.race([
        read(o.ledgerDir, new Date(since), o.priceOverride),
        new Promise<never>((_, rej) => {
          timer = setTimeout(() => rej(new Error("ledger read timed out")), timeoutMs);
        }),
      ]);
      const sums = new Map<string, { input: number; output: number; usd: number; priced: boolean }>();
      for (const e of events) {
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
      const next = new Map<string, WolfTokens>();
      for (const [wolf, s] of sums) next.set(wolf, { input: s.input, output: s.output, ...(s.priced ? { usd: Math.round(s.usd * 100) / 100 } : {}) });
      totals = next;
    } catch {
      /* keep the last totals */
    } finally {
      clearTimeout(timer);
      inFlight = false;
    }
  }
  return {
    totals() {
      const t = now();
      if (!inFlight && (startedAt === undefined || t - startedAt >= every)) {
        inFlight = true;
        startedAt = t;
        void refresh(t);
      }
      return totals;
    },
  };
}
