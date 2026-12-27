import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createActivityStore } from "./store.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), "hubd-act-golden-"));
  tmp.push(d);
  return d;
};
const NOV = Date.UTC(2026, 10, 15);
const rec = (id: string) => ({ v: 1 as const, id, ts: 1_700_000_000_000, verb: "curate-done" as const, actor: { kind: "hub" as const, title: "curator" } });

describe("activity store on disk", () => {
  it("appends one JSON line plus \\n per record to the UTC month file, nothing else", () => {
    const d = dir();
    const s = createActivityStore({ dataDir: d, now: () => NOV });
    expect(s.append(rec("a1"))).toBe("stored");
    expect(s.append(rec("a2"))).toBe("stored");
    expect(readFileSync(join(d, "ledger", "activity-2026-11.jsonl"), "utf8")).toBe(
      '{"v":1,"id":"a1","ts":1700000000000,"verb":"curate-done","actor":{"kind":"hub","title":"curator"}}\n' +
        '{"v":1,"id":"a2","ts":1700000000000,"verb":"curate-done","actor":{"kind":"hub","title":"curator"}}\n',
    );
  });

  it("loads a hand-written legacy file: skips a torn line, dedupes its ids, reports its size", () => {
    const d = dir();
    mkdirSync(join(d, "ledger"));
    const text = '{"v":1,"id":"old1","ts":1,"verb":"curate-done","actor":{"kind":"hub","title":"curator"}}\n{"v":1,"id":"old2","ts":2,"ver';
    writeFileSync(join(d, "ledger", "activity-2026-10.jsonl"), text);
    const s = createActivityStore({ dataDir: d, now: () => NOV });
    expect(s.readAll().map((r) => r.id)).toEqual(["old1"]);
    expect(s.append(rec("old1"))).toBe("duplicate");
    expect(s.sizeBytes()).toBe(Buffer.byteLength(text));
  });

  it("an empty hub has no records and size 0", () => {
    const s = createActivityStore({ dataDir: dir(), now: () => NOV });
    expect(s.readAll()).toEqual([]);
    expect(s.sizeBytes()).toBe(0);
  });
});
