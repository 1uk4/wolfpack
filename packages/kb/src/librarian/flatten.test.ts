import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { flatten } from "./flatten.js";

let dir: string, kb: string, tree: string;
const entry = (id: string, section?: string) => `---\nid: ${id}\ntitle: ${id}\n${section ? `section: ${section}\n` : ""}---\n\nbody of ${id}\n`;
const sec = (id: string, extra: Record<string, unknown> = {}) => ({ id, domain: "d", parent: null, title: id, childIds: [], ...extra });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "flatten-"));
  kb = join(dir, "kb");
  tree = join(dir, "sections", "_sections.json");
  const ed = join(kb, "domains", "d", "entries");
  mkdirSync(ed, { recursive: true });
  mkdirSync(join(dir, "sections"));
  writeFileSync(join(ed, "e1.md"), entry("e1", "sec-a"));
  writeFileSync(join(ed, "e2.md"), entry("e2", "sec-a"));
  writeFileSync(join(ed, "e3.md"), entry("e3", "sec-gone"));
  writeFileSync(join(ed, "e4.md"), entry("e4"));
  writeFileSync(join(ed, "e5.md"), "no frontmatter at all");
  writeFileSync(tree, JSON.stringify([
    sec("sec-a"),
    sec("sec-b", { entryIds: ["e2", "ghost"] }),
    sec("sec-c", { title: "" }),
  ], null, 2));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const hashes = () => {
  const ed = join(kb, "domains", "d", "entries");
  return readdirSync(ed).map((f) => [f, readFileSync(join(ed, f), "utf-8")]);
};

describe("kb flatten", () => {
  it("a dry run writes nothing and reports the seeded mismatches", () => {
    const before = readFileSync(tree, "utf-8"), mtime = statSync(tree).mtimeMs;
    const r = flatten({ kbBase: kb, sectionsPath: tree });
    expect(readFileSync(tree, "utf-8")).toBe(before);
    expect(statSync(tree).mtimeMs).toBe(mtime);
    expect(readdirSync(join(dir, "sections"))).toEqual(["_sections.json"]);
    const d = r.report.domains[0]!;
    expect(d).toMatchObject({ domain: "d", filesOnDisk: 5, parseable: 4, unparseable: ["e5"], unplaced: ["e3", "e4"], listedAfterApply: 2 });
    expect(d.shape).toMatchObject({
      sections: 3, withEntryIds: 1, withoutEntryIds: 2, emptySections: ["sec-b", "sec-c"], untitledSections: ["sec-c"],
      danglingEntryIds: [{ section: "sec-b", entryId: "ghost" }], idsInTwoSections: [],
      missingSectionRefs: [{ entryId: "e3", section: "sec-gone" }], noSectionLine: ["e4"],
    });
    expect(r.report.sectionsToChange).toBe(3); // sec-a gains two ids, sec-b loses both, sec-c gains an empty list
    expect(r.alreadyFlat).toBe(false);
  });

  it("apply backs up the tree, backfills entryIds, leaves entry files byte-identical, and a rerun writes nothing", () => {
    const original = readFileSync(tree, "utf-8");
    const entriesBefore = hashes();
    const r = flatten({ kbBase: kb, sectionsPath: tree, apply: true, now: () => new Date("2026-11-30T10:00:00.000Z") });
    expect(r.violations).toEqual([]);
    expect(r.applied).toBe(true);
    expect(readFileSync(r.backupPath!, "utf-8")).toBe(original);
    expect(r.backupPath).toBe(`${tree}.pre-flatten-2026-11-30T10-00-00-000Z`);
    const after = JSON.parse(readFileSync(tree, "utf-8")) as Array<{ id: string; entryIds: string[] }>;
    expect(Object.fromEntries(after.map((s) => [s.id, s.entryIds]))).toEqual({ "sec-a": ["e1", "e2"], "sec-b": [], "sec-c": [] });
    expect(r.entryFilesUnchanged).toEqual({ unchanged: 5, total: 5 });
    expect(hashes()).toEqual(entriesBefore);
    expect(r.report.domains[0]!.unplaced).toEqual(["e3", "e4"]); // recorded, not dropped

    const treeBytes = readFileSync(tree, "utf-8"), files = readdirSync(join(dir, "sections")).sort();
    const again = flatten({ kbBase: kb, sectionsPath: tree, apply: true });
    expect(again.alreadyFlat).toBe(true);
    expect(again.applied).toBe(false);
    expect(readFileSync(tree, "utf-8")).toBe(treeBytes);
    expect(readdirSync(join(dir, "sections")).sort()).toEqual(files); // no second backup
  });
});
