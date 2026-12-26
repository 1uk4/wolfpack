import { describe, expect, it } from "vitest";
import {
  PreconditionFailedDetailsSchema,
  PreconditionFailedErrorSchema,
  RevisionSchema,
  formatEtag,
  ifMatchHolds,
  parseEtag,
  parseIfMatch,
  preconditionFailedDetails,
} from "./revision.js";

const E = "3fa9c01b";

describe("revision and etag", () => {
  it("accepts non-negative integers only as a revision", () => {
    expect(RevisionSchema.safeParse(0).success).toBe(true);
    for (const bad of [-1, 1.5, "1", Number.NaN]) expect(RevisionSchema.safeParse(bad).success, String(bad)).toBe(false);
  });

  it("formats the etag as <epoch>.<revision> and parses it back, with or without header quotes", () => {
    expect(formatEtag(E, 7)).toBe("3fa9c01b.7");
    expect(parseEtag("3fa9c01b.7")).toEqual({ epoch: E, revision: 7 });
    expect(parseEtag('"3fa9c01b.7"')).toEqual({ epoch: E, revision: 7 });
    expect(parseEtag('"3fa9c01b.7')).toBeUndefined();
    expect(parseEtag("7")).toBeUndefined();
    expect(parseEtag('"7"')).toBeUndefined();
    expect(parseEtag('W/"3fa9c01b.7"')).toBeUndefined();
    expect(parseEtag("3fa9c01b.07")).toBeUndefined();
    expect(parseEtag("3FA9C01B.7")).toBeUndefined();
    expect(() => formatEtag(E, -1)).toThrow();
    expect(() => formatEtag("zz", 1)).toThrow();
  });

  it("matches If-Match on epoch and revision, with * matching any", () => {
    const cur = { epoch: E, revision: 3 };
    expect(ifMatchHolds(parseIfMatch("3fa9c01b.3")!, cur)).toBe(true);
    expect(ifMatchHolds(parseIfMatch("3fa9c01b.3")!, { epoch: E, revision: 4 })).toBe(false);
    expect(ifMatchHolds(parseIfMatch("3fa9c01b.3")!, { epoch: "aaaaaaaa", revision: 3 })).toBe(false);
    expect(ifMatchHolds(parseIfMatch("*")!, { epoch: E, revision: 9 })).toBe(true);
    expect(parseIfMatch("3fa9c01b.3, 3fa9c01b.4")).toBeUndefined();
    expect(parseIfMatch("  3fa9c01b.3  ")).toEqual({ kind: "etag", epoch: E, revision: 3 });
    expect(parseIfMatch(" * ")).toEqual({ kind: "any" });
    expect(parseIfMatch('W/"3fa9c01b.3"')).toBeUndefined();
  });

  it("rejects revisions beyond the safe integer range", () => {
    expect(RevisionSchema.safeParse(Number.MAX_SAFE_INTEGER).success).toBe(true);
    expect(RevisionSchema.safeParse(Number.MAX_SAFE_INTEGER + 1).success).toBe(false);
    expect(parseEtag("3fa9c01b.9007199254740993")).toBeUndefined();
  });

  it("validates 412 details in both the single-item and batch forms", () => {
    const env = (details: unknown) => ({ error: { code: "precondition_failed", message: "stale", requestId: "r1", details } });
    expect(PreconditionFailedErrorSchema.safeParse(env(preconditionFailedDetails("3fa9c01b.3", "3fa9c01b.5"))).success).toBe(true);
    expect(PreconditionFailedErrorSchema.safeParse(env({ index: 1, id: "w2", etag: "3fa9c01b.9" })).success).toBe(true);
    expect(PreconditionFailedErrorSchema.safeParse(env({ expected: 3 })).success).toBe(false);
  });

  it("describes a precondition failure with the expected and current etags", () => {
    const d = preconditionFailedDetails("3fa9c01b.3", "3fa9c01b.5");
    expect(d).toEqual({ expected: "3fa9c01b.3", current: "3fa9c01b.5", etag: "3fa9c01b.5" });
    expect(PreconditionFailedDetailsSchema.safeParse(d).success).toBe(true);
  });
});
