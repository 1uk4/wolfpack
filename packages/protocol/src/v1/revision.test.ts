import { describe, expect, it } from "vitest";
import { PreconditionFailedDetailsSchema, PreconditionFailedErrorSchema, RevisionSchema, formatEtag, ifMatchHolds, parseEtag, parseIfMatch, preconditionFailedDetails } from "./revision.js";

describe("revision and etag", () => {
  it("accepts non-negative integers only as a revision", () => {
    expect(RevisionSchema.safeParse(0).success).toBe(true);
    for (const bad of [-1, 1.5, "1", Number.NaN]) expect(RevisionSchema.safeParse(bad).success, String(bad)).toBe(false);
  });

  it("formats the etag from the revision alone and parses it back", () => {
    expect(formatEtag(7)).toBe('"7"');
    expect(parseEtag('"7"')).toBe(7);
    expect(parseEtag("7")).toBeUndefined();
    expect(parseEtag('W/"7"')).toBeUndefined();
    expect(parseEtag('"07"')).toBeUndefined();
    expect(() => formatEtag(-1)).toThrow();
  });

  it("matches If-Match against the current revision, with * matching any", () => {
    expect(ifMatchHolds(parseIfMatch('"3"')!, 3)).toBe(true);
    expect(ifMatchHolds(parseIfMatch('"3"')!, 4)).toBe(false);
    expect(ifMatchHolds(parseIfMatch("*")!, 9)).toBe(true);
    expect(parseIfMatch('"3", "4"')).toBeUndefined();
    expect(parseIfMatch('  "3"  ')).toEqual({ kind: "revision", revision: 3 });
    expect(parseIfMatch(' * ')).toEqual({ kind: "any" });
    expect(parseIfMatch('W/"3"')).toBeUndefined();
  });

  it("rejects revisions beyond the safe integer range", () => {
    expect(RevisionSchema.safeParse(Number.MAX_SAFE_INTEGER).success).toBe(true);
    expect(RevisionSchema.safeParse(Number.MAX_SAFE_INTEGER + 1).success).toBe(false);
    expect(parseEtag('"9007199254740993"')).toBeUndefined();
  });

  it("validates 412 details in both the single-item and batch forms", () => {
    const env = (details: unknown) => ({ error: { code: "precondition_failed", message: "stale", requestId: "r1", details } });
    expect(PreconditionFailedErrorSchema.safeParse(env(preconditionFailedDetails(3, 5))).success).toBe(true);
    expect(PreconditionFailedErrorSchema.safeParse(env({ index: 1, id: "w2", etag: '"9"' })).success).toBe(true);
    expect(PreconditionFailedErrorSchema.safeParse(env({ expected: "x" })).success).toBe(false);
  });

  it("describes a 412 with expected and current revisions", () => {
    const d = preconditionFailedDetails(3, 5);
    expect(d).toEqual({ expected: 3, current: 5, etag: '"5"' });
    expect(PreconditionFailedDetailsSchema.safeParse(d).success).toBe(true);
  });
});
