import { describe, expect, it } from "vitest";
import { CreateWorkRequestSchema, WorkItemResponseSchema } from "../../index.js";
import { recordVisibleLength } from "./work-writes.js";

describe("recordVisibleLength", () => {
  it("drops terminated comments, counts an unterminated opener as text, and stays linear on many openers", () => {
    expect(recordVisibleLength("ab<!-- src:x -->cd<!-- y -->")).toBe(4);
    expect(recordVisibleLength("ab<!--cd")).toBe(8);
    expect(recordVisibleLength("a<!-->b")).toBe(7);
    const evil = "<!--".repeat(10000);
    const t = Date.now();
    expect(recordVisibleLength(evil)).toBe(40000);
    expect(Date.now() - t).toBeLessThan(100);
  });
});

const item = { id: "t1", title: "T", kind: "task", stage: "plan", domain: "wolfpack" };

describe("WorkItemResponseSchema", () => {
  it("keeps the reassigned list a move reports, and parses without it", () => {
    const withIt = WorkItemResponseSchema.parse({ item, reassigned: [{ id: "t1", from: null, to: "alice" }] });
    expect(withIt.reassigned).toEqual([{ id: "t1", from: null, to: "alice" }]);
    expect(WorkItemResponseSchema.parse({ item }).reassigned).toBeUndefined();
  });
});

describe("CreateWorkRequestSchema", () => {
  const body = { domain: "wolfpack", title: "T", assignee: "example-wolf" };
  it("accepts the six default kinds and rejects an unknown one", () => {
    for (const kind of ["idea", "initiative", "feature", "task", "issue", "spike"]) {
      expect(CreateWorkRequestSchema.safeParse({ ...body, kind }).success).toBe(true);
    }
    expect(CreateWorkRequestSchema.safeParse({ ...body, kind: "epic" }).success).toBe(false);
  });
});
