// wolfpack-test: no-cache
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UsageEvent } from "@wolfpack/usage";
import { describe, expect, it, vi } from "vitest";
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

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("wolf tokens over the last 24 h", () => {
  it("returns the cached totals at once and sums each wolf's tokens and priced dollars inside the rolling window after the background read", async () => {
    const asked: Date[] = [];
    const t = createWolfTokens({
      ledgerDir: "/ledger",
      now: () => NOW,
      read: async (_d, since) => (
        asked.push(since),
        [ev("alpha", 1, 100, 10, 0.5), ev("alpha", 23.9, 200, 20, 0.25), ev("alpha", 24.1, 5000, 500, 9), ev("beta", 2, 7, 3), ev("alpha", -1, 1, 1)]
      ),
    });
    expect(t.totals().size).toBe(0); // first call: nothing cached yet, the read runs off the caller's path
    await tick();
    const totals = t.totals();
    expect(asked).toEqual([new Date(NOW - 24 * 3_600_000)]);
    expect(totals.get("alpha")).toEqual({ input: 300, output: 30, usd: 0.75 }); // cache tokens are not counted; a call older than 24 h or in the future is out
    expect(totals.get("beta")).toEqual({ input: 7, output: 3 }); // no priced call: no usd
    expect(totals.has("gamma")).toBe(false);
  });

  it("refreshes at most every minIntervalMs with one read in flight, and keeps the last totals when a read fails", async () => {
    let now = NOW;
    let reads = 0;
    let fail = false;
    let release: (() => void) | undefined;
    const t = createWolfTokens({
      ledgerDir: "/ledger",
      now: () => now,
      minIntervalMs: 15_000,
      read: async () => {
        reads++;
        if (fail) throw new Error("torn");
        await new Promise<void>((r) => (release = r));
        return [ev("alpha", 1, 10, 1)];
      },
    });
    t.totals();
    now += 20_000;
    t.totals(); // interval passed but the first read is still running
    expect(reads).toBe(1);
    release!();
    await tick();
    expect(t.totals().get("alpha")).toEqual({ input: 10, output: 1 }); // 20 s since the start: the next call starts the second read
    expect(reads).toBe(2);
    release!();
    await tick();
    now += 5_000;
    t.totals();
    expect(reads).toBe(2); // within 15 s of the last start
    now += 15_000;
    fail = true;
    t.totals();
    await tick();
    expect(reads).toBe(3);
    expect(t.totals().get("alpha")).toEqual({ input: 10, output: 1 }); // the failed read kept the last totals
  });

  it("gives up on a hung ledger read after the timeout so the next refresh runs", async () => {
    vi.useFakeTimers();
    try {
      let now = NOW;
      let reads = 0;
      const t = createWolfTokens({
        ledgerDir: "/ledger",
        now: () => now,
        minIntervalMs: 15_000,
        readTimeoutMs: 30_000,
        read: () => (++reads === 1 ? new Promise(() => {}) : Promise.resolve([ev("alpha", 1, 10, 1)])),
      });
      t.totals();
      now += 20_000;
      t.totals();
      expect(reads).toBe(1); // still waiting on the hung read
      await vi.advanceTimersByTimeAsync(30_000);
      now += 20_000;
      t.totals();
      await vi.advanceTimersByTimeAsync(0);
      expect(reads).toBe(2);
      expect(t.totals().get("alpha")).toEqual({ input: 10, output: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("prices a restated plug-in row with the pack's price override", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wt-price-"));
    const plugin = join(dir, "plugins", "acme");
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, "package.json"), JSON.stringify({ wolfpack: { apiVersion: 1, providers: ["acme-plan"], ownCredentials: true } }));
    vi.stubEnv("WOLFPACK_PLUGINS_DIR", join(dir, "plugins"));
    try {
      const row = { ...ev("alpha", 1, 1_000_000, 0), provider: "acme-plan", billing: "acme-plan", model: "m1", costUsd: undefined, costSource: "unknown" };
      writeFileSync(join(dir, "2026-12.jsonl"), `${JSON.stringify(row)}\n`);
      const priceOverride = { version: "t", models: { m1: { input: 10, output: 0, cacheRead: 0, cacheWrite: 0 } } };
      const t = createWolfTokens({ ledgerDir: dir, now: () => NOW, priceOverride });
      t.totals();
      await new Promise((r) => setTimeout(r, 100));
      expect(t.totals().get("alpha")?.usd).toBe(10);
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads the real ledger file and counts only events inside the window", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wt-"));
    try {
      const lines = [ev("alpha", 1, 100, 10), ev("alpha", 30, 5000, 500), ev("beta", 5, 7, 3)].map((e) => JSON.stringify(e));
      writeFileSync(join(dir, "2026-12.jsonl"), `${lines.join("\n")}\n{torn`);
      const t = createWolfTokens({ ledgerDir: dir, now: () => NOW });
      t.totals();
      await new Promise((r) => setTimeout(r, 100));
      const totals = t.totals();
      expect(totals.get("alpha")).toEqual({ input: 100, output: 10 });
      expect(totals.get("beta")).toEqual({ input: 7, output: 3 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
