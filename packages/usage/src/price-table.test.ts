import { describe, expect, it } from "vitest";
import { estimate } from "./estimate.js";
import { loadPriceOverride, parsePriceTable } from "./price-table.js";
import { DEFAULT_PRICES } from "./prices/default.js";
import { priceEvent, priceLoggedEvent } from "./pricing.js";

const base = {
  ts: "2026-12-01T00:00:00Z",
  wolf: "w",
  source: "engine" as const,
  use: "main",
  provider: "anthropic",
  billing: "api" as const,
  model: "claude-sonnet-4-5",
  input: 1_000_000,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
};
const override = loadPriceOverride({ version: "mine", models: { "anthropic/claude-sonnet-4-5": { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } } });

describe("price table", () => {
  it("prices from the shipped default when no override is given, and stamps its version", () => {
    const e = priceEvent(base);
    expect(e.costUsd).toBeCloseTo(3, 6);
    expect(e.costSource).toBe("computed");
    expect(e.priceTable).toBe(DEFAULT_PRICES.version);
  });

  it("an override changes the price and the stamp names it", () => {
    const e = priceEvent(base, undefined, undefined, override);
    expect(e.costUsd).toBeCloseTo(1, 6);
    expect(e.priceTable).toMatch(new RegExp(`^${DEFAULT_PRICES.version.replace(/[()]/g, "\\$&")}\\+override:[0-9a-f]{6}$`));
  });

  it("a reported cost wins over an override and carries no table stamp", () => {
    const e = priceEvent(base, 7, undefined, override);
    expect(e).toMatchObject({ costUsd: 7, costSource: "reported" });
    expect(e.priceTable).toBeUndefined();
  });

  it("falls back to the pi-ai catalog for a model the default table lacks", () => {
    const e = priceEvent({ ...base, provider: "anthropic", model: "claude-haiku-5-5" });
    expect(e.costSource).toBe("computed");
    expect(e.priceTable).toBe(`${DEFAULT_PRICES.version}+catalog`);
    expect(e.costUsd).toBeGreaterThan(0);
  });

  it("an unknown model stays unpriced: no cost, not zero", () => {
    const e = priceEvent({ ...base, model: "no-such-model" }, undefined, undefined, override);
    expect(e.costSource).toBe("unknown");
    expect(e.costUsd).toBeUndefined();
  });

  it("an override can price a model nobody else knows", () => {
    const o = loadPriceOverride({ version: "x", models: { "no-such-model": { input: 4, output: 0, cacheRead: 0, cacheWrite: 0 } } });
    expect(priceEvent({ ...base, model: "no-such-model" }, undefined, undefined, o).costUsd).toBeCloseTo(4, 6);
  });

  it("priceLoggedEvent and estimate use the same override", () => {
    const { costUsd: _c, ...logged } = { ...base, costUsd: undefined, costSource: "unknown" as const };
    expect(priceLoggedEvent({ ...logged, costSource: "unknown" }, override).costUsd).toBeCloseTo(1, 6);
    const r = estimate({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      input: { low: 1_000_000, high: 1_000_000 },
      output: { low: 0, high: 0 },
      override,
    });
    expect(r.high).toBeCloseTo(1, 6);
  });

  it("parse is strict: unknown keys and bad rates throw; no source means no override", () => {
    expect(() => parsePriceTable({ version: "v", models: {}, extra: 1 })).toThrow(/unknown key/);
    expect(() => parsePriceTable({ version: "v", models: { m: { input: 1, output: 1, cacheRead: 1 } } })).toThrow(/cacheWrite/);
    expect(loadPriceOverride(undefined)).toBeUndefined();
    expect(loadPriceOverride(() => undefined)).toBeUndefined();
  });
});
