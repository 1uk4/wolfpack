import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import type { OverlapPair, Stray } from "./overlap.js";
import { applyPass, needsScan, readOverlapReport, writeOverlapReport, overlapReportFile } from "./overlap-report.js";

const stray = (id: string, to = "B"): Stray => ({
  key: `stray|${id}`,
  entryId: id,
  domain: "d",
  from: "A",
  to,
  toDomain: "d",
  crossDomain: false,
  fromScore: 0.1,
  toScore: 0.9,
});
const pair: OverlapPair = { key: "overlap|P|Q", domain: "d", a: "P", b: "Q", centroidCos: 0.9, aToB: 0, bToA: 0 };
const pass = (...ids: string[]) => ({ strays: ids.map((i) => stray(i)), overlaps: [], scannedAt: "t" });

describe("overlap report hysteresis", () => {
  it("publishes a finding only once two consecutive passes saw it", () => {
    const one = applyPass(undefined, pass("e1"), "s1");
    expect(one.strays).toEqual([]);
    expect(one.pending).toEqual({ "stray|e1": 1 });
    expect(applyPass(one, pass("e1"), "s2").strays.map((s) => s.key)).toEqual(["stray|e1"]);
  });

  it("forgets a finding seen once and then absent", () => {
    const one = applyPass(undefined, pass("e1"), "s1");
    expect(applyPass(one, pass(), "s2").pending).toEqual({});
  });

  it("keeps a published finding after one miss and removes it after two", () => {
    const pub = applyPass(applyPass(undefined, pass("e1"), "s1"), pass("e1"), "s2");
    const once = applyPass(pub, pass(), "s3");
    expect(once.strays).toHaveLength(1);
    expect(once.missing).toEqual({ "stray|e1": 1 });
    expect(applyPass(once, pass(), "s4").strays).toEqual([]);
  });

  it("resets the miss count when a published finding reappears", () => {
    const pub = applyPass(applyPass(undefined, pass("e1"), "s1"), pass("e1"), "s2");
    const back = applyPass(applyPass(pub, pass(), "s3"), pass("e1"), "s4");
    expect(back.missing).toEqual({});
    expect(applyPass(back, pass(), "s5").strays).toHaveLength(1);
  });

  it("keeps the counts when the target flips, and publishes the latest target", () => {
    const one = applyPass(undefined, { strays: [stray("e1", "B")], overlaps: [], scannedAt: "t" }, "s1");
    const two = applyPass(one, { strays: [stray("e1", "C")], overlaps: [], scannedAt: "t" }, "s2");
    expect(two.strays.map((s) => s.to)).toEqual(["C"]);
  });

  it("stays published with no leftover counters over many passes", () => {
    let r = applyPass(undefined, pass("e1"), "s");
    for (let i = 0; i < 4; i++) r = applyPass(r, pass("e1"), "s");
    expect(r.strays.map((s) => s.key)).toEqual(["stray|e1"]);
    expect(r.pending).toEqual({});
    expect(r.missing).toEqual({});
  });

  it("applies the same hysteresis to overlapping pairs", () => {
    const seen = { strays: [], overlaps: [pair], scannedAt: "t" };
    const gone = { strays: [], overlaps: [], scannedAt: "t" };
    const one = applyPass(undefined, seen, "s");
    expect(one.overlaps).toEqual([]);
    const pub = applyPass(one, seen, "s");
    expect(pub.overlaps).toEqual([pair]);
    const miss = applyPass(pub, gone, "s");
    expect(miss.overlaps).toEqual([pair]);
    expect(applyPass(miss, gone, "s").overlaps).toEqual([]);
  });
});

describe("overlap report scan state", () => {
  it("skips an unchanged, settled domain but rescans on a new signature or first sight", () => {
    const r = applyPass(undefined, pass(), "sig");
    expect(needsScan(r, "sig")).toBe(false);
    expect(needsScan(r, "other")).toBe(true);
    expect(needsScan(undefined, "sig")).toBe(true);
  });

  it("keeps scanning a quiet KB until a pending finding publishes", () => {
    const one = applyPass(undefined, pass("e1"), "sig");
    expect(needsScan(one, "sig")).toBe(true);
    const two = applyPass(one, pass("e1"), "sig");
    expect(two.strays).toHaveLength(1);
    expect(needsScan(two, "sig")).toBe(false);
  });

  it("keeps scanning a quiet KB until a missing finding is removed", () => {
    const pub = applyPass(applyPass(undefined, pass("e1"), "sig"), pass("e1"), "sig");
    const once = applyPass(pub, pass(), "sig");
    expect(needsScan(once, "sig")).toBe(true);
    const twice = applyPass(once, pass(), "sig");
    expect(twice.strays).toEqual([]);
    expect(needsScan(twice, "sig")).toBe(false);
  });
});

describe("overlap report file", () => {
  const withRoots = (fn: (roots: KbRoots) => void) => {
    const base = mkdtempSync(join(tmpdir(), "overlap-report-"));
    try {
      fn({ denLocal: base } as unknown as KbRoots);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  };

  it("reads an absent file as empty and round-trips a written report, stamping generatedAt", () => {
    withRoots((roots) => {
      expect(readOverlapReport(roots)).toEqual({ generatedAt: "", domains: {} });
      const d = applyPass(undefined, pass("e1"), "sig");
      writeOverlapReport(roots, { generatedAt: "old", domains: { d } });
      const back = readOverlapReport(roots);
      expect(back.domains.d).toEqual(d);
      expect(back.generatedAt).not.toBe("old");
      expect(Number.isNaN(Date.parse(back.generatedAt))).toBe(false);
    });
  });

  it("defaults every field of a partial domain entry so a hand-edited file never throws", () => {
    withRoots((roots) => {
      mkdirSync(join(roots.denLocal, "sections"), { recursive: true });
      writeFileSync(overlapReportFile(roots), JSON.stringify({ domains: { d: { strays: [stray("e1")] } } }));
      const d = readOverlapReport(roots).domains.d;
      expect(d).toEqual({ scannedAt: "", signature: "", strays: [stray("e1")], overlaps: [], pending: {}, missing: {} });
      expect(needsScan(d, "sig")).toBe(true);
      expect(() => applyPass(d, pass(), "sig")).not.toThrow();
    });
  });
});
