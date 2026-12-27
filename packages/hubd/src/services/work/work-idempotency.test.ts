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
    writeFileSync(
      file,
      [
        { k: "a", s: 201, b: { id: "x" }, t: now, bodyHash: "h1" },
        { k: "b", s: 200, b: {}, t: now, h: "h2" },
        { k: "c", s: 200, b: {}, t: now },
      ]
        .map((o) => JSON.stringify(o))
        .join("\n") + "\n",
    );
    const idem = new WorkIdempotency(file, { now: () => now });
    expect(idem.get("a")).toEqual({ status: 201, body: { id: "x" }, hash: "h1" });
    expect(idem.get("b")).toEqual({ status: 200, body: {}, hash: "h2" });
    expect(idem.get("c")).toBeUndefined();
    const lines = readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines.map((l) => [l.k, l.bodyHash])).toEqual([
      ["a", "h1"],
      ["b", "h2"],
    ]);
  });

  it("rewrites a stored flat refusal body into the v1 envelope", () => {
    const dir = mkdtempSync(join(tmpdir(), "idem-"));
    mkdirSync(join(dir, "link"));
    const file = join(dir, "link", "work-idempotency.jsonl");
    writeFileSync(
      file,
      JSON.stringify({
        k: "r",
        s: 409,
        b: { error: "kept the other", code: "conflict", details: { requestId: "q1", status: "rejected" } },
        t: 1_000_000,
        bodyHash: "h",
      }) + "\n",
    );
    const idem = new WorkIdempotency(file, { now: () => 1_000_000 });
    expect(idem.get("r")?.body).toEqual({ error: { code: "conflict", message: "kept the other", details: { requestId: "q1", status: "rejected" } } });
  });

  const fixture = (lines: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "idem-"));
    mkdirSync(join(dir, "link"));
    const file = join(dir, "link", "work-idempotency.jsonl");
    writeFileSync(file, lines.join("\n") + "\n");
    return file;
  };
  const DAY = 24 * 60 * 60 * 1000;
  const keys = (file: string) =>
    readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l).k);

  it("drops expired hash-less lines and expired hashed lines at the first start, keeps the fresh ones, and does not rewrite again", () => {
    const now = 100 * DAY;
    const file = fixture([
      JSON.stringify({ k: "old1", s: 200, b: {}, t: now - 11 * DAY }),
      JSON.stringify({ k: "old2", s: 200, b: {}, t: now - 10 * DAY }),
      JSON.stringify({ k: "oldh", s: 200, b: {}, t: now - 9 * DAY, bodyHash: "x" }),
      JSON.stringify({ k: "new1", s: 201, b: { id: "1" }, t: now - 2 * DAY, bodyHash: "h1" }),
      JSON.stringify({ k: "nohash-new", s: 200, b: {}, t: now - DAY }),
      JSON.stringify({ k: "new2", s: 201, b: { id: "2" }, t: now - DAY, bodyHash: "h2" }),
    ]);
    const idem = new WorkIdempotency(file, { now: () => now });
    expect(keys(file)).toEqual(["new1", "new2"]);
    expect(idem.get("new2")).toEqual({ status: 201, body: { id: "2" }, hash: "h2" });
    const before = readFileSync(file, "utf8");
    new WorkIdempotency(file, { now: () => now });
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("skips a torn line next to a valid one", () => {
    const file = fixture([JSON.stringify({ k: "a", s: 200, b: {}, t: 1_000_000, bodyHash: "h" }), '{"k":"b","s":2', "not json"]);
    const idem = new WorkIdempotency(file, { now: () => 1_000_000 });
    expect(idem.get("a")?.hash).toBe("h");
    expect(idem.get("b")).toBeUndefined();
  });

  it("maps stored flat refusals to the v1 code with their reason", () => {
    const t = 1_000_000;
    const file = fixture([
      JSON.stringify({ k: "p", s: 409, b: { error: "pending", code: "request_pending" }, t, bodyHash: "h" }),
      JSON.stringify({ k: "f", s: 403, b: { error: "no", code: "request_forbidden" }, t, bodyHash: "h" }),
    ]);
    const idem = new WorkIdempotency(file, { now: () => t });
    expect(idem.get("p")?.body).toEqual({ error: { code: "conflict", message: "pending", details: { reason: "request_pending" } } });
    expect(idem.get("f")?.body).toEqual({ error: { code: "forbidden", message: "no", details: { reason: "request_forbidden" } } });
  });
});
