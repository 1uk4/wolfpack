/** The usage ingester (debounce, error logging) and the pack price override from the environment. */
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createUsageIngester, priceOverrideFromEnv } from "./ingester.js";

describe("priceOverrideFromEnv", () => {
  const table = { version: "mine", models: { "anthropic/claude-sonnet-4-5": { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } } };

  it("reads the pack's price table that workerd passes in WOLFPACK_USAGE_PRICES; none or an unreadable value means no override, and only an unreadable one is logged", () => {
    const logs: string[] = [];
    expect(priceOverrideFromEnv({ WOLFPACK_USAGE_PRICES: JSON.stringify(table) }, (l) => logs.push(l))).toEqual(table);
    expect(priceOverrideFromEnv({}, (l) => logs.push(l))).toBeUndefined();
    expect(logs).toEqual([]);
    expect(priceOverrideFromEnv({ WOLFPACK_USAGE_PRICES: "{nope" }, (l) => logs.push(l))).toBeUndefined();
    const negative = { version: "v", models: { m: { input: -1, output: 0, cacheRead: 0, cacheWrite: 0 } } };
    expect(priceOverrideFromEnv({ WOLFPACK_USAGE_PRICES: JSON.stringify(negative) }, (l) => logs.push(l))).toBeUndefined();
    expect(logs).toHaveLength(2);
  });
});

describe("usage ingester", () => {
  it("appends ingest errors and the locked outcome to usage-ingest.log", async () => {
    const logDir = fs.mkdtempSync(join(os.tmpdir(), "usage-log-"));
    try {
      let n = 0;
      const ing = createUsageIngester({
        den: "/d",
        wolf: "w",
        debounceMs: 5,
        logDir,
        log: () => {},
        ingest: async () => {
          if (n++ === 0) throw new Error("ledger disk full");
          return { locked: true };
        },
      });
      const file = join(logDir, "usage-ingest.log");
      ing.trigger();
      await vi.waitFor(() => expect(fs.readFileSync(file, "utf8")).toContain("ledger disk full"));
      ing.trigger();
      await vi.waitFor(() => expect(fs.readFileSync(file, "utf8")).toContain("locked"));
      ing.stop();
    } finally {
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  });

  function gatedDen() {
    const den = ["a"];
    const ledger = new Set<string>();
    const gates: Array<() => void> = [];
    const ingest = async () => {
      const seen = [...den];
      await new Promise<void>((r) => gates.push(r));
      for (const row of seen) ledger.add(row);
    };
    return { den, ledger, gates, ingest };
  }

  it("copies only memory steps at start with no backfill source, leaving chat rows for the turn-end copy", async () => {
    const scopes: boolean[] = [];
    const ing = createUsageIngester({ den: "/d", wolf: "w", log: () => {}, ingest: async (c) => void scopes.push(c.engineOnly === true) });
    ing.start();
    await vi.waitFor(() => expect(scopes).toEqual([true]));
    ing.stop();
  });

  it("a turn ending during a memory-steps copy still gets its full copy, also when a usage request arrives after it", async () => {
    const scopes: string[] = [];
    const gates: Array<() => void> = [];
    const ing = createUsageIngester({
      den: "/d",
      wolf: "w",
      debounceMs: 1,
      log: () => {},
      ingest: async (c) => {
        scopes.push(c.engineOnly ? "memory" : "all");
        await new Promise<void>((r) => gates.push(r));
      },
    });
    ing.start();
    ing.trigger();
    await new Promise((r) => setTimeout(r, 20));
    const asked = ing.refresh();
    gates[0]!();
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    gates[1]!();
    await asked;
    expect(scopes).toEqual(["memory", "all"]);
    ing.stop();
  });

  it("refresh retries a ledger lock released within its limit", async () => {
    const logDir = fs.mkdtempSync(join(os.tmpdir(), "usage-log-"));
    try {
      let calls = 0;
      let copied = false;
      const ing = createUsageIngester({
        den: "/d",
        wolf: "w",
        logDir,
        log: () => {},
        ingest: async () => {
          if (++calls < 3) return { locked: true };
          copied = true;
          return {};
        },
      });
      await ing.refresh();
      expect(copied).toBe(true);
      ing.stop();
    } finally {
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  });

  it("settled does not wait for the backfill that follows a copy", async () => {
    const ing = createUsageIngester({
      den: "/d",
      wolf: "w",
      log: () => {},
      ingest: async () => {},
      backfill: { wolvesRoot: "/none", hosts: [] },
      runBackfill: () => new Promise(() => {}),
    });
    ing.start();
    await expect(ing.settled()).resolves.toBeUndefined();
    ing.stop();
  });

  it("stop releases a caller waiting on a running copy", async () => {
    const d = gatedDen();
    const ing = createUsageIngester({ den: "/d", wolf: "w", log: () => {}, ingest: d.ingest });
    const asked = ing.refresh(60_000);
    expect(d.gates).toHaveLength(1);
    ing.stop();
    await expect(asked).resolves.toBeUndefined();
  });

  it("releases the caller of a copy that throws before returning a promise", async () => {
    const logDir = fs.mkdtempSync(join(os.tmpdir(), "usage-log-"));
    try {
      const ing = createUsageIngester({
        den: "/d",
        wolf: "w",
        logDir,
        log: () => {},
        ingest: () => {
          throw new Error("no ledger");
        },
      });
      await expect(ing.refresh(60_000)).resolves.toBeUndefined();
      ing.stop();
    } finally {
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  });

  it("refresh during a running copy waits for one more, shared by concurrent callers, so a row logged meanwhile is in the ledger", async () => {
    const d = gatedDen();
    const ing = createUsageIngester({ den: "/d", wolf: "w", debounceMs: 1, log: () => {}, ingest: d.ingest });
    ing.trigger();
    await vi.waitFor(() => expect(d.gates).toHaveLength(1));
    d.den.push("late");
    let done = 0;
    const both = Promise.all([ing.refresh().then(() => done++), ing.refresh().then(() => done++)]);
    d.gates[0]!();
    await vi.waitFor(() => expect(d.gates).toHaveLength(2));
    expect(done).toBe(0);
    d.gates[1]!();
    await both;
    expect([...d.ledger]).toEqual(["a", "late"]);
    expect(d.gates).toHaveLength(2);
    ing.stop();
  });

  it("refresh gives up on a lock held past its limit, a throwing copy or a slow one, and starts nothing after stop", async () => {
    const logDir = fs.mkdtempSync(join(os.tmpdir(), "usage-log-"));
    try {
      let calls = 0;
      let mode: "locked" | "throw" | "slow" = "locked";
      const ing = createUsageIngester({
        den: "/d",
        wolf: "w",
        logDir,
        log: () => {},
        ingest: async () => {
          calls++;
          if (mode === "locked") return { locked: true };
          if (mode === "throw") throw new Error("ledger disk full");
          return new Promise(() => {});
        },
      });
      await expect(ing.refresh(20)).resolves.toBeUndefined();
      mode = "throw";
      await expect(ing.refresh()).resolves.toBeUndefined();
      mode = "slow";
      await expect(ing.refresh(20)).resolves.toBeUndefined();
      ing.stop();
      const before = calls;
      await ing.refresh();
      await new Promise((r) => setTimeout(r, 300));
      expect(calls).toBe(before);
    } finally {
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  });

  it("a usage request during the start copy does not cost the start backfill", async () => {
    let backfills = 0;
    const ing = createUsageIngester({
      den: "/d",
      wolf: "w",
      log: () => {},
      ingest: async () => {},
      backfill: { wolvesRoot: "/r", hosts: [] },
      runBackfill: async () => void backfills++,
    });
    ing.start();
    await ing.refresh();
    await vi.waitFor(() => expect(backfills).toBe(1));
    ing.stop();
  });

  it("refresh does not wait for the legacy backfill", async () => {
    let backfills = 0;
    const ing = createUsageIngester({
      den: "/d",
      wolf: "w",
      log: () => {},
      ingest: async () => {},
      backfill: { wolvesRoot: "/r", hosts: [] },
      runBackfill: () => {
        backfills++;
        return new Promise(() => {});
      },
    });
    ing.start();
    await vi.waitFor(() => expect(backfills).toBe(1));
    await expect(ing.refresh(60_000)).resolves.toBeUndefined();
    ing.stop();
  });
});
