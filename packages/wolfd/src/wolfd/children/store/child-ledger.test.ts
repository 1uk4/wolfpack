/** The per-child ledger file: a crash can tear the last line, and reads and later appends must survive it. */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ChildLedger } from "./child-ledger.js";

const entry = (id: number, text: string) => JSON.stringify({ id, at: "2026-01-01T00:00:00.000Z", from: "parent", to: "child", kind: "steer", text });
const tornDen = () => {
  const den = mkdtempSync(join(tmpdir(), "ledger-torn-"));
  mkdirSync(join(den, "wolfd", "ledgers"), { recursive: true });
  writeFileSync(join(den, "wolfd", "ledgers", "c.jsonl"), `${entry(1, "a")}\n{"id":2,"at":"2026`);
  return den;
};

describe("ChildLedger with a torn last line", () => {
  it("skips the torn last line on read without throwing", () => {
    const errors: unknown[] = [];
    expect(new ChildLedger(tornDen(), (e) => errors.push(e)).read("c").map((e) => e.text)).toEqual(["a"]);
    expect(errors).toEqual([]);
  });

  it("keeps an entry appended after the torn line readable, numbered after the last whole entry", () => {
    const l = new ChildLedger(tornDen(), () => {});
    l.append("c", "child", "parent", "result", "b");
    expect(l.read("c").map((e) => [e.id, e.text])).toEqual([
      [1, "a"],
      [2, "b"],
    ]);
  });

  it("cuts back a torn tail longer than one read chunk", () => {
    const den = tornDen();
    writeFileSync(join(den, "wolfd", "ledgers", "c.jsonl"), `${entry(1, "a")}\n${"x".repeat(10_000)}`);
    const l = new ChildLedger(den, () => {});
    l.append("c", "child", "parent", "result", "b");
    expect(l.read("c").map((e) => [e.id, e.text])).toEqual([
      [1, "a"],
      [2, "b"],
    ]);
  });
});
