import type { UsageEvent } from "@wolfpack/usage";
import { describe, expect, it } from "vitest";
import { createWolfTokens } from "./wolf-tokens.js";

const NOW = Date.parse("2026-12-23T18:00:00Z");
const ev = (wolf: string, hoursAgo: number, input: number, output: number, costUsd?: number): UsageEvent =>
  ({
    ts: new Date(NOW - hoursAgo * 3_600_000).toISOString(),
    wolf,
    source: "engine",
    use: "main",
    provider: "anthropic",
    billing: "api",
    model: "m",
    input,
    output,
    cacheRead: 999,
    cacheWrite: 999,
    ...(costUsd !== undefined ? { costUsd } : {}),
    costSource: costUsd !== undefined ? "computed" : "unknown",
  }) as UsageEvent;

describe("wolf tokens over the last 24 h", () => {
  it("sums each wolf's input and output tokens and priced dollars inside the rolling window only", () => {
    const asked: Date[] = [];
    const t = createWolfTokens({
      ledgerDir: "/ledger",
      now: () => NOW,
      read: (_d, since) => (
        asked.push(since),
        [ev("alpha", 1, 100, 10, 0.5), ev("alpha", 23.9, 200, 20, 0.25), ev("alpha", 24.1, 5000, 500, 9), ev("beta", 2, 7, 3), ev("alpha", -1, 1, 1)]
      ),
    });
    const totals = t.totals();
    expect(asked).toEqual([new Date(NOW - 24 * 3_600_000)]);
    expect(totals.get("alpha")).toEqual({ input: 300, output: 30, usd: 0.75 }); // cache tokens are not counted; a call older than 24 h or in the future is out
    expect(totals.get("beta")).toEqual({ input: 7, output: 3 }); // no priced call: no usd
    expect(totals.has("gamma")).toBe(false);
  });

  it("re-reads the ledger at most every minIntervalMs, and keeps the last totals when a read fails", () => {
    let now = NOW;
    let reads = 0;
    let fail = false;
    const t = createWolfTokens({
      ledgerDir: "/ledger",
      now: () => now,
      minIntervalMs: 15_000,
      read: () => {
        reads++;
        if (fail) throw new Error("torn");
        return [ev("alpha", 1, 10, 1)];
      },
    });
    t.totals();
    now += 5_000;
    t.totals();
    expect(reads).toBe(1);
    now += 15_000;
    fail = true;
    expect(t.totals().get("alpha")).toEqual({ input: 10, output: 1 });
    expect(reads).toBe(2);
  });
});
