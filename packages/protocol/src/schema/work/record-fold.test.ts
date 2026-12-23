import { describe, expect, it } from "vitest";
import { foldRecord } from "./record-fold.js";
import { recordOverLimit, recordVisibleLength } from "./work-writes.js";

const line = (n: number, text = `Step ${n} done. Long trailing detail that is dropped from the summary ${"x".repeat(60)}`) =>
  `- 10:${String(n % 60).padStart(2, "0")} [hub·change] ${text} <!-- src:o${n} -->`;
const rec = (n: number) => Array.from({ length: n }, (_, i) => line(i)).join("\n");
const CAP = 1500;
const fresh = line(900);

describe("foldRecord", () => {
  it("folds the oldest bullets into one Earlier line at the top, keeps the newest verbatim, and returns exactly the dropped bullets", () => {
    const r = foldRecord(rec(20), fresh, CAP);
    const out = r.record.split("\n");
    expect(out[0]).toMatch(/^- Earlier: Step 0 done; Step 1 done/);
    expect(out.at(-1)).toBe(line(19));
    expect(out.filter((l) => l.startsWith("- Earlier")).length).toBe(1);
    expect(r.dropped.length).toBeGreaterThan(0);
    expect(r.dropped[0]).toBe(line(0));
    expect(r.dropped).toEqual(Array.from({ length: r.dropped.length }, (_, i) => line(i)));
    expect(recordOverLimit(`${r.record}\n${fresh}`, CAP)).toBe(false);
  });

  it("re-folding a folded Record changes nothing", () => {
    const once = foldRecord(rec(20), fresh, CAP).record;
    expect(foldRecord(once, fresh, CAP)).toEqual({ record: once, dropped: [] });
  });

  it("a second fold merges into the single Earlier line and does not re-drop it", () => {
    const first = foldRecord(rec(20), fresh, CAP);
    const grown = `${first.record}\n${Array.from({ length: 12 }, (_, i) => line(100 + i)).join("\n")}`;
    const second = foldRecord(grown, fresh, CAP);
    expect(second.record.split("\n").filter((l) => l.startsWith("- Earlier")).length).toBe(1);
    expect(second.record).toContain("Step 0 done");
    expect(second.dropped.some((l) => l.startsWith("- Earlier"))).toBe(false);
  });

  it("when the Earlier line overflows its budget the oldest clauses go, and across 3 folds every dropped bullet is in the dropped lists", () => {
    let record = rec(30);
    const all = new Set(record.split("\n"));
    const archived: string[] = [];
    for (let f = 0; f < 3; f++) {
      const r = foldRecord(record, fresh, 1100);
      archived.push(...r.dropped);
      record = r.record + "\n" + Array.from({ length: 10 }, (_, i) => line(200 + f * 10 + i)).join("\n");
      for (let i = 0; i < 10; i++) all.add(line(200 + f * 10 + i));
    }
    const still = new Set(record.split("\n"));
    for (const l of all) expect(still.has(l) || archived.includes(l)).toBe(true);
    const earlier = record.split("\n").find((l) => l.startsWith("- Earlier"))!;
    expect(recordVisibleLength(earlier)).toBeLessThanOrEqual(600);
    expect(earlier).not.toContain("Step 0 done");
  });

  it("keeps the id bound after a fold: the Earlier line carries only the newest ids", () => {
    const many = Array.from(
      { length: 40 },
      (_, i) => `- 10:00 [hub·change] Item ${i} <!-- src:${Array.from({ length: 30 }, (_, k) => `id${i}-${k}-${"q".repeat(10)}`).join(",")} -->`,
    ).join("\n");
    const r = foldRecord(many, "- 11:00 [hub·change] new <!-- src:n1 -->", 1000);
    const earlier = r.record.split("\n")[0]!;
    expect((earlier.match(/id\d+-\d+-/g) ?? []).length).toBeLessThanOrEqual(20);
    expect(recordOverLimit(`${r.record}\n- 11:00 [hub·change] new <!-- src:n1 -->`, 1000)).toBe(false);
  });

  it("does not split a clause inside a version number and truncates by code point, not UTF-16 unit", () => {
    const ver = foldRecord(`${line(1, "Bumped to v1.2.3 for the console release")}\n${rec(15)}`, fresh, 900);
    expect(ver.record.split("\n")[0]).toContain("Bumped to v1.2.3 for the console release");
    const emoji = "\u{1F600}".repeat(80);
    const r = foldRecord(`${line(1, emoji)}\n${rec(15)}`, fresh, 900);
    expect(r.record.split("\n")[0]).toContain("\u{1F600}".repeat(69) + "\u2026");
    expect(r.record).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it("puts the Earlier line after a leading Record heading, not inside a group", () => {
    const grouped = `## Record\n\n### Decisions\n\n${rec(20)}`;
    const r = foldRecord(grouped, fresh, CAP);
    const lines = r.record.split("\n");
    expect(lines.indexOf(lines.find((l) => l.startsWith("- Earlier"))!)).toBe(2);
  });

  it("a Record without bullets that cannot fit is left alone (the caller then refuses with log_full)", () => {
    const prose = "x".repeat(2000);
    expect(foldRecord(prose, fresh, CAP)).toEqual({ record: prose, dropped: [] });
  });

  it("leaves a Record that fits alone", () => {
    expect(foldRecord(rec(3), fresh, 100000)).toEqual({ record: rec(3), dropped: [] });
  });
});
