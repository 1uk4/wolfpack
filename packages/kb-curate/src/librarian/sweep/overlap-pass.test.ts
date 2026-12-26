import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import type { Section } from "@wolfpack/kb-core/knowledge";
import { writeSections } from "@wolfpack/kb-store/store";
import type { EntryVector } from "../state/embed.js";
import { runOverlapStep } from "./overlap-pass.js";
import { overlapReportFile, readOverlapReport } from "./overlap-report.js";

const section = (id: string, domain: string, entryIds: string[]) =>
  ({
    id,
    domain,
    parent: null,
    depth: 0,
    label: id,
    title: id,
    centroid: [],
    memberCount: entryIds.length,
    childIds: [],
    entryIds,
    summary: "s",
    summaryHash: "h",
    dirty: false,
    memberCountAtLastLabel: 0,
    created: "2026-10-01",
    updated: "2026-10-01",
  }) as unknown as Section;
const vec = (entryId: string, domain: string, vector: number[]): EntryVector => ({ entryId, canonicalId: "", domain, vector });

// d1/S1: four x-ish entries (varied directions and lengths) and "s", which points the way d2/T's entries do.
const VECTORS: EntryVector[] = [
  vec("a1", "d1", [3, 0.4, 0.1]),
  vec("a2", "d1", [2, -0.3, 0.2]),
  vec("a3", "d1", [1, 0.05, -0.1]),
  vec("a4", "d1", [4, 0.2, 0.3]),
  vec("s", "d1", [0.3, 2, 0.4]),
  vec("b1", "d2", [0.2, 3, 0.1]),
  vec("b2", "d2", [-0.1, 2, 0.3]),
  vec("b3", "d2", [0.1, 1.5, -0.2]),
];
const S1 = ["a1", "a2", "a3", "a4", "s"];
const T = ["b1", "b2", "b3"];

describe("runOverlapStep", () => {
  let base: string;
  let roots: KbRoots;
  let loads: number;
  const far = () => Date.now() + 60_000;
  const notes: string[] = [];
  const step = (deadlineAt = far(), vectors = VECTORS) =>
    runOverlapStep({
      roots,
      deadlineAt,
      notify: (m) => notes.push(m),
      loadVectors: async () => {
        loads++;
        return vectors;
      },
    });
  /** Steps until a pass finds nothing to do; fails when that takes more than `cap` passes. */
  const settle = async (cap = 20) => {
    for (let i = 0; i < cap; i++) if (Object.keys(await step()).length === 0) return i;
    throw new Error(`still scanning after ${cap} passes`);
  };

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "kb-overlap-pass-"));
    roots = { kbBase: join(base, "base"), opsRoot: join(base, "ops"), denLocal: join(base, "den") };
    writeSections(roots, [section("S1", "d1", S1), section("T", "d2", T)]);
    loads = 0;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(base, { recursive: true, force: true });
  });

  it("scans one domain per pass, the longest unscanned first", async () => {
    expect(await step()).toEqual({ domain: "d1" });
    expect(Object.keys(readOverlapReport(roots).domains)).toEqual(["d1"]);
    expect(await step()).toEqual({ domain: "d2" });
    expect(Object.keys(readOverlapReport(roots).domains).sort()).toEqual(["d1", "d2"]);
  });

  it("publishes a stray only on its second pass, with real scores, in the den-local report file", async () => {
    let seenPending = false;
    for (let i = 0; i < 10 && !readOverlapReport(roots).domains.d1?.strays.length; i++) {
      await step();
      const d1 = readOverlapReport(roots).domains.d1;
      if (d1 && d1.strays.length === 0 && d1.pending["stray|s"] === 1) seenPending = true;
    }
    expect(seenPending).toBe(true);
    const [stray] = readOverlapReport(roots).domains.d1.strays;
    expect(stray).toMatchObject({ key: "stray|s", from: "S1", to: "T", crossDomain: true });
    expect(stray.toScore).toBeGreaterThan(stray.fromScore + 0.1);
    expect(overlapReportFile(roots)).toBe(join(roots.denLocal, "sections", "_overlap-report.json"));
  });

  it("scans nothing and loads nothing once settled and unchanged", async () => {
    await settle();
    const settledLoads = loads;
    expect(await step()).toEqual({});
    expect(await step()).toEqual({});
    expect(loads).toBe(settledLoads);
  });

  it("a changed tree makes the domain due again", async () => {
    await settle();
    const before = loads;
    writeSections(roots, [
      section(
        "S1",
        "d1",
        S1.filter((i) => i !== "a3"),
      ),
      section("T", "d2", T),
    ]);
    expect(await step()).toEqual({ domain: "d1" });
    expect(loads).toBe(before + 1);
  });

  it("a change in one domain makes only that domain due", async () => {
    await settle();
    const d1At = readOverlapReport(roots).domains.d1.scannedAt;
    writeSections(roots, [section("S1", "d1", S1), section("T", "d2", T.slice(0, 2))]);
    expect(await step()).toEqual({ domain: "d2" });
    expect(readOverlapReport(roots).domains.d1.scannedAt).toBe(d1At);
    await settle();
    expect(readOverlapReport(roots).domains.d1.scannedAt).toBe(d1At);
  });

  it("drops report entries for domains that no longer exist", async () => {
    await settle();
    writeSections(roots, [section("S1", "d1", S1)]);
    await settle();
    expect(Object.keys(readOverlapReport(roots).domains)).toEqual(["d1"]);
  });

  it("starts no scan past the tick budget and writes nothing", async () => {
    expect(await step(Date.now() - 1)).toEqual({ skipped: "budget" });
    expect(loads).toBe(0);
    expect(existsSync(overlapReportFile(roots))).toBe(false);
  });

  it("a budget that runs out in the middle of a scan drops the pass and writes nothing", async () => {
    const many: EntryVector[] = Array.from({ length: 80 }, (_, i) => vec(`m${i}`, "d1", [1 + (i % 7) * 0.1, (i % 5) * 0.2, 0.1 * (i % 3)]));
    writeSections(roots, [
      section(
        "S1",
        "d1",
        many.map((v) => v.entryId),
      ),
    ]);
    const deadline = 1_000_000;
    let calls = 0;
    // the first two checks (before and after the vectors load) pass; the first one at a yield inside the scan finds the budget spent
    vi.spyOn(Date, "now").mockImplementation(() => (++calls <= 2 ? deadline - 1 : deadline + 1));
    expect(await step(deadline, many)).toEqual({ skipped: "budget" });
    expect(existsSync(overlapReportFile(roots))).toBe(false);
  });

  it("stops after 4 settling passes when findings keep flipping, and resumes after a change", async () => {
    // each pass a different entry of d1/S1 points the way of T, so a new stray is always pending and the counters never close
    const flipping = (k: number) =>
      VECTORS.map((v) =>
        v.entryId === "s" ? vec("s", "d1", [2, 0.1, 0.1]) : v.entryId === ["a1", "a2", "a4"][k % 3] ? vec(v.entryId, "d1", [0.2, 3, 0.1]) : v,
      );
    let k = 0;
    const flip = () => step(far(), flipping(k++));
    const d1Passes = async () => {
      let n = 0;
      for (let i = 0; i < 12; i++) {
        const r = await flip();
        if (r.domain === "d1") n++;
      }
      return n;
    };
    expect(await d1Passes()).toBe(5); // the changed pass plus 4 settling passes
    expect(await d1Passes()).toBe(0);
    expect(notes.filter((m) => m.startsWith("overlap: d1: settled after 4 passes; report frozen until the domain changes"))).toHaveLength(1);
    writeSections(roots, [
      section(
        "S1",
        "d1",
        S1.filter((i) => i !== "a3"),
      ),
      section("T", "d2", T),
    ]);
    expect(await d1Passes()).toBe(5);
  });
});
