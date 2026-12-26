import { describe, it, expect } from "vitest";
import { isSafeKbId, isSafeSegment } from "./safe-path.js";

describe("isSafeSegment", () => {
  it("accepts split ids <topicId>~<slug> and plain ids", () => {
    expect(isSafeSegment("kb-sweep-performance~sweep-lock")).toBe(true);
    expect(isSafeSegment("work-wolfpack-Tz00003")).toBe(true);
  });
  it("rejects traversal and separators", () => {
    for (const bad of ["..", ".", "../x", "a/b", "a\\b", "a b", "", "~/x"]) expect(isSafeSegment(bad)).toBe(false);
  });
});

describe("isSafeKbId", () => {
  it("accepts plain ids and rejects traversal, separators, non-strings and over 96 chars", () => {
    expect(isSafeKbId("kb-wolfpack-Tz00003")).toBe(true);
    expect(isSafeKbId("a".repeat(96))).toBe(true);
    for (const bad of ["a..b", "a/b", "a b", "", "a".repeat(97), 5, undefined]) expect(isSafeKbId(bad)).toBe(false);
  });
});
