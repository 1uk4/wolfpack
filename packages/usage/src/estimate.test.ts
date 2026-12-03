import { describe, expect, it } from "vitest";
import { estimate } from "./estimate.js";

describe("estimate", () => {
  it("prices the low and high ends of a token range ($3/M in, $15/M out)", () => {
    const r = estimate({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      input: { low: 1_000_000, high: 2_000_000 },
      output: { low: 100_000, high: 200_000 },
    });
    expect(r.low).toBeCloseTo(4.5, 6);
    expect(r.high).toBeCloseTo(9, 6);
    expect(r.unpriced).toBeUndefined();
  });

  it("prices a subscription call as its API-equivalent", () => {
    const r = estimate({
      provider: "claude-stateless",
      billing: "subscription",
      model: "claude-sonnet-4-5",
      input: { low: 1_000_000, high: 1_000_000 },
      output: { low: 0, high: 0 },
    });
    expect(r.high).toBeCloseTo(3, 6);
  });

  it("flags an unknown model as unpriced instead of returning a zero price", () => {
    const r = estimate({ provider: "anthropic", model: "no-such-model", input: { low: 10, high: 20 }, output: { low: 1, high: 2 } });
    expect(r).toEqual({ low: 0, high: 0, unpriced: true });
  });
});
