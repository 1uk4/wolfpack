import { describe, expect, it } from "vitest";
import { startAtRange } from "./compaction.js";

describe("startAtRange", () => {
  it("runs from the kept tail to the window less the reserve and background", () => {
    expect(startAtRange(200_000, undefined)).toEqual({ minStartAt: 20_000, maxStartAt: 150_848 });
  });
  it("follows a custom reserve and kept tail", () => {
    expect(startAtRange(200_000, { reserveTokens: 50_000, keepRecentTokens: 1000 })).toEqual({ minStartAt: 1000, maxStartAt: 117_232 });
  });
  it("answers a max below the min for a window too small, never below zero", () => {
    expect(startAtRange(64_000, undefined)).toEqual({ minStartAt: 20_000, maxStartAt: 14_848 });
    expect(startAtRange(32_000, undefined)).toEqual({ minStartAt: 20_000, maxStartAt: 0 });
  });
  it("has no range when compaction is off", () => {
    expect(startAtRange(200_000, { enabled: false })).toEqual({});
  });
});
