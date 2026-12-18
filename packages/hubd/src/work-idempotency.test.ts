import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WorkIdempotency } from "./work-idempotency.js";

describe("WorkIdempotency load", () => {
  it("loads bodyHash and h lines, skips a hash-less line, and rewrites the file once", () => {
    const dir = mkdtempSync(join(tmpdir(), "idem-"));
    mkdirSync(join(dir, "link"));
    const file = join(dir, "link", "work-idempotency.jsonl");
    const now = 1_000_000;
    writeFileSync(file, [
      { k: "a", s: 201, b: { id: "x" }, t: now, bodyHash: "h1" },
      { k: "b", s: 200, b: {}, t: now, h: "h2" },
      { k: "c", s: 200, b: {}, t: now },
    ].map((o) => JSON.stringify(o)).join("\n") + "\n");
    const idem = new WorkIdempotency(file, { now: () => now });
    expect(idem.get("a")).toEqual({ status: 201, body: { id: "x" }, hash: "h1" });
    expect(idem.get("b")).toEqual({ status: 200, body: {}, hash: "h2" });
    expect(idem.get("c")).toBeUndefined();
    const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => [l.k, l.bodyHash])).toEqual([["a", "h1"], ["b", "h2"]]);
  });

  it("rewrites a stored flat refusal body into the v1 envelope", () => {
    const dir = mkdtempSync(join(tmpdir(), "idem-"));
    mkdirSync(join(dir, "link"));
    const file = join(dir, "link", "work-idempotency.jsonl");
    writeFileSync(file, JSON.stringify({ k: "r", s: 409, b: { error: "kept the other", code: "conflict", details: { requestId: "q1", status: "rejected" } }, t: 1_000_000, bodyHash: "h" }) + "\n");
    const idem = new WorkIdempotency(file, { now: () => 1_000_000 });
    expect(idem.get("r")?.body).toEqual({ error: { code: "conflict", message: "kept the other", details: { requestId: "q1", status: "rejected" } } });
  });
});
