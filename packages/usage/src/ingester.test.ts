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
});
