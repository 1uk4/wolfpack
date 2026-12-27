import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Engine } from "@wolfpack/engine";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import { entriesDir } from "@wolfpack/kb-store/shared";
import { sweep } from "./sweep.js";
import { readSections, sectionsFile, writeSections, membershipOf } from "@wolfpack/kb-store/store";
import { buildFlatKb, writeFlatEntry } from "../state/flat-fixture.js";
import type { Namer } from "../rebuild/rebuild.js";
import type { EntryVector } from "../tree/route.js";

// An idle tick (empty inbox) places entries that no section lists, a few per tick, from cached vectors.
describe("idle tick places unplaced entries", () => {
  let base: string;
  let roots: KbRoots;
  let vectors: EntryVector[];
  const engine = { call: vi.fn(), usage: { summarize: () => ({}) } } as unknown as Engine;
  const namer: Namer = async () => ({ title: "n", summary: "s" });
  const tick = () => sweep({ engine, roots, namer, replaceDryRun: true, loadEntryVectors: async () => vectors } as never);
  const listed = () =>
    readSections(roots)
      .flatMap((s) => s.entryIds ?? [])
      .sort();

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "kb-unplaced-"));
    roots = { kbBase: join(base, "base"), opsRoot: join(base, "ops"), denLocal: join(base, "den") };
    mkdirSync(join(roots.opsRoot, "inbox", "w1"), { recursive: true });
    buildFlatKb(roots, { domain: "wp", sections: [{ id: "sec-wp-aaaaaa", entries: ["e-00", "e-01"] }], unplaced: ["u-00"] });
    const secs = readSections(roots);
    secs[0].centroid = [1, 0, 0, 0] as never;
    writeSections(roots, secs);
    vectors = ["e-00", "e-01", "u-00"].map((id) => ({ entryId: id, canonicalId: id, domain: "wp", vector: [1, 0.05, 0, 0] }));
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it("lists an entry no section lists, and leaves a settled KB alone", async () => {
    await tick();
    expect(listed()).toEqual(["e-00", "e-01", "u-00"]);
    expect(membershipOf(roots, "wp").unplaced).toEqual([]);
    expect(readFileSync(join(entriesDir(roots, "wp"), "u-00.md"), "utf8")).not.toMatch(/^section:/m);
    const before = statSync(sectionsFile(roots)).mtimeMs;
    await new Promise((r) => setTimeout(r, 20));
    await tick();
    expect(statSync(sectionsFile(roots)).mtimeMs).toBe(before);
  });

  it("places at most 5 per tick and skips an entry with no cached vector", async () => {
    for (let i = 0; i < 7; i++) {
      writeFlatEntry(roots, "wp", `v-0${i}`);
      vectors.push({ entryId: `v-0${i}`, canonicalId: `v-0${i}`, domain: "wp", vector: [1, 0.05, 0, 0] });
    }
    writeFlatEntry(roots, "wp", "novec");
    await tick();
    expect(listed().filter((i) => i.startsWith("v-") || i === "u-00")).toHaveLength(5);
    await tick();
    await tick();
    expect(listed()).toEqual(["e-00", "e-01", "u-00", "v-00", "v-01", "v-02", "v-03", "v-04", "v-05", "v-06"]);
    expect(membershipOf(roots, "wp").unplaced).toEqual(["novec"]);
  });

  it("places a later entry on the first tick although 25 earlier unplaced entries have no vector", async () => {
    for (let i = 0; i < 25; i++) writeFlatEntry(roots, "wp", `a-${String(i).padStart(2, "0")}`);
    writeFlatEntry(roots, "wp", "z-ok");
    vectors.push({ entryId: "z-ok", canonicalId: "z-ok", domain: "wp", vector: [1, 0.05, 0, 0] });
    await tick();
    expect(listed()).toContain("z-ok");
    expect(membershipOf(roots, "wp").unplaced).toHaveLength(25);
  });
});
