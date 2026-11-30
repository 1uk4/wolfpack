import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readSections, writeSections, readSectionIndex, foldSections, sectionsFile } from "./sections.js";
import { checkMembership } from "./membership-check.js";
import { retireEntries } from "./retire.js";
import { ev, type KbRoots } from "../shared/index.js";
import { entriesDir } from "../shared/index.js";
import { listEntryFiles, readEntryCached } from "./entry-cache.js";

let testRoot: string;
let roots: KbRoots;
const mk = (id: string, extra: Record<string, unknown> = {}) => ({ id, domain: "fit", parent: null, depth: 0, label: id, title: id, centroid: [], memberCount: 0, childIds: [], summary: "s", summaryHash: "", dirty: false, memberCountAtLastLabel: 0, created: "2026-11-01", updated: "2026-11-01", ...extra }) as never;
const entryFile = (id: string, section: string) => writeFileSync(join(entriesDir(roots, "fit"), `${id}.md`), `---\nid: ${id}\ntitle: ${id}\ndomain: fit\nsummary: s\nsection: ${section}\n---\nbody`);

/** Every entry on disk as {id, section line}: the ground truth the entryIds must agree with. */
function diskEntries() {
  const dir = entriesDir(roots, "fit");
  return listEntryFiles(dir).map((f) => ({ id: f.slice(0, -3), section: String(readEntryCached(join(dir, f))!.fields.section ?? "") }));
}

beforeEach(() => {
  testRoot = join(tmpdir(), `kb-member-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  roots = { kbBase: join(testRoot, "base"), opsRoot: join(testRoot, "ops"), denLocal: join(testRoot, "den") };
  mkdirSync(entriesDir(roots, "fit"), { recursive: true });
  mkdirSync(join(roots.denLocal, "sections"), { recursive: true });
});
afterEach(() => rmSync(testRoot, { recursive: true, force: true }));

describe("checkMembership", () => {
  it("lists every kind of disagreement between section lines and entryIds", () => {
    const entries = [{ id: "a", section: "s1" }, { id: "b", section: "s1" }, { id: "c", section: "s1" }, { id: "d", section: "s2" }];
    const sections = [{ id: "s1", entryIds: ["a", "c", "ghost"] }, { id: "s2", entryIds: ["c", "b"] }];
    expect(checkMembership(entries, sections)).toEqual([
      { kind: "wrong-section", entryId: "b", section: "s1", listedIn: "s2" },
      { kind: "duplicate", entryId: "c", sections: ["s1", "s2"] },
      { kind: "missing", entryId: "d", section: "s2" },
      { kind: "dangling", entryId: "ghost", section: "s1" },
    ]);
    expect(checkMembership([{ id: "a", section: "s1" }], [{ id: "s1", entryIds: ["a"] }])).toEqual([]);
  });
});

describe("_sections.json entryIds", () => {
  it("reads a file with and without entryIds, as a bare array, and indexes entry -> section", () => {
    writeSections(roots, [mk("s1", { entryIds: ["a", "b"] }), mk("s2")]);
    expect(Array.isArray(JSON.parse(readFileSync(sectionsFile(roots), "utf-8")))).toBe(true);
    expect(readSections(roots).map((s) => s.entryIds)).toEqual([["a", "b"], undefined]);
    expect([...readSectionIndex(roots)]).toEqual([["a", "s1"], ["b", "s1"]]);
    writeSections(roots, [mk("s1", { entryIds: ["z"] })]); // a rewrite refreshes the cached index
    expect([...readSectionIndex(roots)]).toEqual([["z", "s1"]]);
  });

  it("a fold of the ledger reproduces membership: a placement moves the entry, a rebuild snapshot carries it", () => {
    const base = [ev.sectionCreated({ sectionId: "s1", domain: "fit", parent: null, label: "one" }), ev.sectionCreated({ sectionId: "s2", domain: "fit", parent: null, label: "two" }),
      ev.entryPlaced({ entryId: "a", sectionId: "s1", basis: "routed", fit: 0.9 }),
      ev.entryPlaced({ entryId: "b", sectionId: "s1", basis: "routed", fit: 0.9 }),
      ev.entryPlaced({ entryId: "a", sectionId: "s2", basis: "routed", fit: 0.9 })];
    expect(foldSections(base).map((s) => [s.id, s.entryIds])).toEqual([["s1", ["b"]], ["s2", ["a"]]]);
    const snap = [{ ...mk("s3", { entryIds: ["a", "b"] }), centroid: undefined }] as unknown as Array<Record<string, unknown>>;
    expect(foldSections([...base, ev.sectionsReplaced("fit", snap)]).map((s) => [s.id, s.entryIds])).toEqual([["s3", ["a", "b"]]]);
  });
});

describe("tree writers keep entryIds equal to the section lines", () => {
  it("retire removes the entry from its section's entryIds", () => {
    entryFile("kb-fit-aaaaaaa", "s1");
    entryFile("kb-fit-bbbbbbb", "s1");
    writeSections(roots, [mk("s1", { entryIds: ["kb-fit-aaaaaaa", "kb-fit-bbbbbbb"] })]);
    retireEntries(roots, ["kb-fit-aaaaaaa"], { reason: "dup" });
    expect(readSections(roots)[0]!.entryIds).toEqual(["kb-fit-bbbbbbb"]);
    expect(checkMembership(diskEntries(), readSections(roots))).toEqual([]);
  });
});
