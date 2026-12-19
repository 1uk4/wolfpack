/** wolfd feeds the usage ledger itself: a finished turn triggers an ingest of this wolf's den (the break behind work-wolfpack-2lGbN3k). */
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { createUsageIngester, priceOverrideFromEnv } from "./usage-ingest.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage } from "./testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "./testing/test-wolf.js";

let tw: TestWolf | undefined;
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
});

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

describe("wolfd usage ingest", () => {
  it("never writes $HOME/.wolfpack/usage when the caller names no ledger dir", async () => {
    const fakeHome = fs.mkdtempSync(join(os.tmpdir(), "usage-home-"));
    const saved = { home: process.env.HOME, dir: process.env.WOLFPACK_USAGE_DIR };
    process.env.HOME = fakeHome;
    delete process.env.WOLFPACK_USAGE_DIR;
    try {
      tw = await startTestWolf({ script: [fauxAssistantMessage("one")], usageIngestDebounceMs: 20 });
      await tw.submit("a");
      await settle(500);
      expect(fs.existsSync(join(fakeHome, ".wolfpack"))).toBe(false);
    } finally {
      if (saved.home === undefined) delete process.env.HOME; else process.env.HOME = saved.home;
      if (saved.dir !== undefined) process.env.WOLFPACK_USAGE_DIR = saved.dir;
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it("ingests this wolf's den once after finished turns, debounced", async () => {
    const calls: Array<{ den: string; wolf: string; ledgerDir: string }> = [];
    tw = await startTestWolf({
      script: [fauxAssistantMessage("one"), fauxAssistantMessage("two")],
      usageIngest: async (o) => void calls.push(o),
      usageIngestDebounceMs: 60,
      usageLedgerDir: "/tmp/ledger-for-test",
    });
    await tw.submit("a");
    await tw.submit("b");
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await settle(200);
    expect(calls).toEqual([{ den: join(tw.wolf.config.den), wolf: "testwolf", ledgerDir: "/tmp/ledger-for-test" }]);
  });

  it("logs an ingest failure once and still completes the turn", async () => {
    const lines: string[] = [];
    tw = await startTestWolf({
      script: [fauxAssistantMessage("one")],
      usageIngest: async () => {
        throw new Error("ledger disk full");
      },
      usageIngestDebounceMs: 20,
      log: (l) => lines.push(l),
    });
    const events = await tw.submit("a");
    expect(events.at(-1)).toMatchObject({ type: "turn-end", reason: "complete" });
    await vi.waitFor(() => expect(lines.filter((l) => l.includes("ledger disk full"))).toHaveLength(1));
  });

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
});
