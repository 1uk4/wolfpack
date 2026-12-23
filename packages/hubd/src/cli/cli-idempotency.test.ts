import { describe, expect, it } from "vitest";
import { idempotencyKeepMs } from "./cli.js";

describe("HUBD_IDEMPOTENCY_KEEP_DAYS", () => {
  it("is unset (the 7 day default) when empty, a number of days in ms otherwise, and refuses 0, negatives and non-numbers", () => {
    expect(idempotencyKeepMs({})).toBeUndefined();
    expect(idempotencyKeepMs({ HUBD_IDEMPOTENCY_KEEP_DAYS: "  " })).toBeUndefined();
    expect(idempotencyKeepMs({ HUBD_IDEMPOTENCY_KEEP_DAYS: "14" })).toBe(14 * 86_400_000);
    expect(idempotencyKeepMs({ HUBD_IDEMPOTENCY_KEEP_DAYS: "0.5" })).toBe(43_200_000);
    for (const bad of ["0", "-1", "NaN", "abc", "Infinity"])
      expect(() => idempotencyKeepMs({ HUBD_IDEMPOTENCY_KEEP_DAYS: bad })).toThrow(/HUBD_IDEMPOTENCY_KEEP_DAYS/);
  });
});
