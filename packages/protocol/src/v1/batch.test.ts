import { describe, expect, it } from "vitest";
import { BatchPatchRequestSchema, checkBatchPreconditions } from "./batch.js";

const op = (i: number) => ({ id: `w${i}`, if_match: 'aaaaaaaa.1', note: "n" });

describe("batch patch schema", () => {
  it("accepts 50 ops and rejects 51 or none", () => {
    expect(BatchPatchRequestSchema.safeParse({ ops: Array.from({ length: 50 }, (_, i) => op(i)) }).success).toBe(true);
    expect(BatchPatchRequestSchema.safeParse({ ops: Array.from({ length: 51 }, (_, i) => op(i)) }).success).toBe(false);
    expect(BatchPatchRequestSchema.safeParse({ ops: [] }).success).toBe(false);
  });

  it("requires id and if_match on every op and rejects unknown keys", () => {
    expect(BatchPatchRequestSchema.safeParse({ ops: [{ id: "w1", note: "n" }] }).success).toBe(false);
    expect(BatchPatchRequestSchema.safeParse({ ops: [{ if_match: 'aaaaaaaa.1', note: "n" }] }).success).toBe(false);
    expect(BatchPatchRequestSchema.safeParse({ ops: [{ ...op(1), bogus: 1 }] }).success).toBe(false);
  });
});

describe("batch op shape", () => {
  const parse = (ops: unknown[]) => BatchPatchRequestSchema.safeParse({ ops }).success;
  it("rejects two ops on the same item", () => {
    expect(parse([op(1), { id: "w1", if_match: 'aaaaaaaa.1', title: "t" }])).toBe(false);
    expect(parse([op(1), op(2)])).toBe(true);
  });

  it("requires exactly one field per op, counting recordAppend as one", () => {
    expect(parse([{ id: "w1", if_match: 'aaaaaaaa.1' }])).toBe(false);
    expect(parse([{ id: "w1", if_match: 'aaaaaaaa.1', note: "n", title: "t" }])).toBe(false);
    const lines = [{ at: "10:00", src: "w", kind: "change", text: "x", ids: ["a"] }];
    expect(parse([{ id: "w1", if_match: 'aaaaaaaa.1', op: "recordAppend", lines, group: "Changes" }])).toBe(true);
    expect(parse([{ id: "w1", if_match: 'aaaaaaaa.1', op: "recordAppend", lines, note: "n" }])).toBe(false);
  });
});

describe("batch preconditions", () => {
  it("passes when every if_match is current", () => {
    expect(checkBatchPreconditions([op(1), op(2)], { w1: 'aaaaaaaa.1', w2: 'aaaaaaaa.1' })).toEqual({ ok: true });
  });

  it("fails the whole batch with 412 on the first stale op, naming it and the current etag", () => {
    expect(checkBatchPreconditions([op(1), op(2), op(3)], { w1: 'aaaaaaaa.1', w2: 'aaaaaaaa.9', w3: 'aaaaaaaa.8' })).toMatchObject({
      ok: false,
      status: 412,
      code: "precondition_failed",
      details: { index: 1, id: "w2", etag: 'aaaaaaaa.9' },
    });
  });

  it("treats * as matching any existing item and rejects a non-ETag if_match", () => {
    expect(checkBatchPreconditions([{ id: "w1", if_match: "*" }], { w1: 'aaaaaaaa.7' })).toEqual({ ok: true });
    expect(BatchPatchRequestSchema.safeParse({ ops: [{ id: "w1", if_match: "r1", note: "n" }] }).success).toBe(false);
  });

  it("fails with 404 when an op names a missing item", () => {
    expect(checkBatchPreconditions([op(1)], {})).toMatchObject({ ok: false, status: 404, code: "not_found", details: { index: 0, id: "w1" } });
  });
});
