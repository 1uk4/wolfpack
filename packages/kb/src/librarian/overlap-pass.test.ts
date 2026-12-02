import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { KbRoots } from "../shared/index.js";
import type { Section } from "../schema/knowledge.js";
import { writeSections } from "../store/index.js";
import type { EntryVector } from "./embed.js";
import { runOverlapStep } from "./overlap-pass.js";
import { overlapReportFile, readOverlapReport } from "./overlap-report.js";

const section = (id: string, domain: string, entryIds: string[]) =>
  ({ id, domain, parent: null, depth: 0, label: id, title: id, centroid: [], memberCount: entryIds.length, childIds: [], entryIds, summary: "s", summaryHash: "h", dirty: false, memberCountAtLastLabel: 0, created: "2026-10-01", updated: "2026-10-01" }) as unknown as Section;
const vec = (entryId: string, domain: string, vector: number[]): EntryVector => ({ entryId, canonicalId: "", domain, vector });

// d1/S1 holds three x-entries and one entry ("s") that really belongs with d2/T's y-entries.
const VECTORS: EntryVector[] = [
  vec("a1", "d1", [1, 0.05]), vec("a2", "d1", [1, -0.05]), vec("a3", "d1", [1, 0]), vec("s", "d1", [0.1, 1]),
  vec("b1", "d2", [0.05, 1]), vec("b2", "d2", [-0.05, 1]), vec("b3", "d2", [0, 1]),
];

describe("runOverlapStep", () => {
  let base: string;
  let roots: KbRoots;
  let loads: number;
  const far = () => Date.now() + 60_000;
  const step = (deadlineAt = far()) => runOverlapStep({ roots, deadlineAt, loadVectors: async () => { loads++; return VECTORS; } });

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "kb-overlap-pass-"));
    roots = { kbBase: join(base, "base"), opsRoot: join(base, "ops"), denLocal: join(base, "den") };
    writeSections(roots, [section("S1", "d1", ["a1", "a2", "a3", "s"]), section("T", "d2", ["b1", "b2", "b3"])]);
    loads = 0;
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it("scans one domain per pass, the longest unscanned first", async () => {
    expect(await step()).toEqual({ domain: "d1" });
    expect(Object.keys(readOverlapReport(roots).domains)).toEqual(["d1"]);
    expect(await step()).toEqual({ domain: "d2" });
    expect(Object.keys(readOverlapReport(roots).domains).sort()).toEqual(["d1", "d2"]);
  });

  it("reports a stray only after two passes, in the den-local report file", async () => {
    await step(); // d1
    await step(); // d2
    expect(readOverlapReport(roots).domains.d1.strays).toEqual([]);
    expect(await step()).toEqual({ domain: "d1" }); // d1 still has a pending finding and is the oldest
    const d1 = readOverlapReport(roots).domains.d1;
    expect(d1.strays.map((s) => s.key)).toEqual(["stray|s"]);
    expect(d1.strays[0]).toMatchObject({ from: "S1", to: "T", crossDomain: true });
    expect(overlapReportFile(roots)).toBe(join(roots.denLocal, "sections", "_overlap-report.json"));
  });

  it("scans nothing once the findings are settled and nothing changed", async () => {
    for (let i = 0; i < 6; i++) await step();
    const settledLoads = loads;
    expect(await step()).toEqual({});
    expect(loads).toBe(settledLoads);
  });

  it("starts no scan past the tick budget and writes nothing", async () => {
    expect(await step(Date.now() - 1)).toEqual({ skipped: "budget" });
    expect(loads).toBe(0);
    expect(existsSync(overlapReportFile(roots))).toBe(false);
  });
});
