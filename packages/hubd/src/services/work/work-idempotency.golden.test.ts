import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WorkIdempotency } from "./work-idempotency.js";

const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), "idem-golden-"));
  return { dir, file: join(dir, "link", "work-idempotency.jsonl") };
};
const NOW = 1_000_000;

describe("work idempotency file bytes", () => {
  it("appends one exact JSONL line per add, mode 0600", () => {
    const { file } = fresh();
    const idem = new WorkIdempotency(file, { now: () => NOW });
    idem.add("a", { status: 201, body: { id: "x" }, hash: "h1" });
    idem.add("b", { status: 200, body: null, hash: "h2" });
    expect(readFileSync(file, "utf8")).toBe(
      '{"k":"a","s":201,"b":{"id":"x"},"t":1000000,"bodyHash":"h1"}\n{"k":"b","s":200,"b":null,"t":1000000,"bodyHash":"h2"}\n',
    );
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("starts the next add on a fresh line after a torn last line", () => {
    const { dir, file } = fresh();
    mkdirSync(join(dir, "link"));
    writeFileSync(file, '{"k":"a","s":200,"b":1,"t":1000000,"bodyHash":"h1"}\n{"k":"torn","s":2');
    const idem = new WorkIdempotency(file, { now: () => NOW });
    idem.add("c", { status: 200, body: 2, hash: "h3" });
    expect(readFileSync(file, "utf8")).toBe(
      '{"k":"a","s":200,"b":1,"t":1000000,"bodyHash":"h1"}\n{"k":"torn","s":2\n{"k":"c","s":200,"b":2,"t":1000000,"bodyHash":"h3"}\n',
    );
  });

  it("loads a legacy `h` line, rewrites it as bodyHash with exact bytes, tightens the mode to 0600 and leaves no tmp file", () => {
    const { dir, file } = fresh();
    mkdirSync(join(dir, "link"));
    writeFileSync(file, '{"k":"a","s":200,"b":{},"t":1000000,"h":"h1"}\n{"k":"old","s":200,"b":{},"t":1000000}\n');
    chmodSync(file, 0o644);
    const idem = new WorkIdempotency(file, { now: () => NOW });
    expect(idem.get("a")).toEqual({ status: 200, body: {}, hash: "h1" });
    expect(readFileSync(file, "utf8")).toBe('{"k":"a","s":200,"b":{},"t":1000000,"bodyHash":"h1"}\n');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(dir, "link"))).toEqual(["work-idempotency.jsonl"]);
  });

  it("leaves a wide-mode file with only fresh hashed lines at the mode 0600 too", () => {
    const { dir, file } = fresh();
    mkdirSync(join(dir, "link"));
    writeFileSync(file, '{"k":"a","s":200,"b":{},"t":1000000,"bodyHash":"h1"}\n');
    chmodSync(file, 0o644);
    new WorkIdempotency(file, { now: () => NOW });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).toBe('{"k":"a","s":200,"b":{},"t":1000000,"bodyHash":"h1"}\n');
  });
});
