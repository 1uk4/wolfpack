import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { planRebuild, commitRebuild, restoreRebuild, listRebuildBackups, type RebuildEntry } from "../rebuild/rebuild.js";
import { membershipOf, readSections, recordEntryMoves, digestMembership } from "@wolfpack/kb-store/store";
import { renderDomainDigest } from "../produce/domains.js";
import { buildFlatKb } from "./flat-fixture.js";
import { entriesDir, type KbRoots } from "@wolfpack/kb-store/shared";

let root: string;
let roots: KbRoots;
beforeEach(() => {
  root = join(tmpdir(), `kb-flatrt-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  roots = { kbBase: join(root, "base"), opsRoot: join(root, "ops"), denLocal: join(root, "den") };
  mkdirSync(entriesDir(roots, "fit"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const IDS = ["a1", "a2", "a3", "b1", "b2", "b3"];
const vec = (axis: number, k: number) => Array.from({ length: 8 }, (_, d) => (d === 0 ? 3 : 0) + (d === axis ? 1.2 : 0) + (d === 7 ? k * 0.01 : 0));

describe("flat KB: move, rebuild, restore", () => {
  it("no entry disappears from membershipOf or the digest, and every entry is listed exactly once", async () => {
    buildFlatKb(roots, {
      domain: "fit",
      sections: [
        { id: "s1", entries: ["a1", "a2", "a3"] },
        { id: "s2", entries: ["b1", "b2", "b3"] },
      ],
    });
    recordEntryMoves(roots, [{ id: "a1", to: "s2" }]); // the move
    const entries: RebuildEntry[] = IDS.map((id, i) => ({ id, title: id, summary: "s", vector: vec(id.startsWith("a") ? 1 : 2, i) }));
    const plan = await planRebuild({ domain: "fit", entries, namer: async () => ({ title: "Topic", summary: "t" }) });
    commitRebuild(roots, plan);
    restoreRebuild(roots, listRebuildBackups(roots)[0]);

    const listedOnce = readSections(roots)
      .flatMap((s) => s.entryIds ?? [])
      .sort();
    expect(listedOnce).toEqual(IDS); // each id exactly once, none lost, none doubled
    const m = membershipOf(roots, "fit");
    expect(m.unplaced).toEqual([]);
    expect(Object.fromEntries(m.map)).toEqual({ a1: "s2", a2: "s1", a3: "s1", b1: "s2", b2: "s2", b3: "s2" });

    renderDomainDigest(roots, "fit");
    const digest = JSON.parse(readFileSync(join(roots.kbBase, "domains", "fit", "_digest.json"), "utf-8"));
    expect([...digestMembership(digest).keys()].sort()).toEqual(IDS);
  });
});
