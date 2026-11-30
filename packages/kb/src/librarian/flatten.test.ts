import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { flatten, flattenExitCode, flattenGuard, formatFlatten } from "./flatten.js";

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
    expect(r.blockers).toEqual(["d: 2 unplaced entries (in no section after apply)", "d: 1 unparseable entry"]);
    expect(flattenExitCode(r)).toBe(2); // a dry run that finds unplaced or unparseable entries is not a clean pass
  });

  it("apply backs up the tree, backfills entryIds, leaves entry files byte-identical, and a rerun writes nothing", () => {
    const original = readFileSync(tree, "utf-8");
    const entriesBefore = hashes();
    const r = flatten({ kbBase: kb, sectionsPath: tree, apply: true, allowUnplaced: true, now: () => new Date("2026-11-30T10:00:00.000Z") });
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
    const again = flatten({ kbBase: kb, sectionsPath: tree, apply: true }); // unplaced entries are recorded, yet a rerun is a clean no-op
    expect(again.alreadyFlat).toBe(true);
    expect(again.applied).toBe(false);
    expect(again.violations).toEqual([]);
    expect(flattenExitCode(again)).toBe(0);
    expect(flattenExitCode(flatten({ kbBase: kb, sectionsPath: tree }))).toBe(0); // dry run on the flat tree: nothing to decide
    expect(formatFlatten(again, true)).not.toMatch(/NOT SAFE/);
    expect(readFileSync(tree, "utf-8")).toBe(treeBytes);
    expect(readdirSync(join(dir, "sections")).sort()).toEqual(files); // no second backup
  });

  it("apply with unplaced or unparseable entries refuses (exit 1) and writes nothing, unless allowUnplaced", () => {
    const before = readFileSync(tree, "utf-8");
    const r = flatten({ kbBase: kb, sectionsPath: tree, apply: true });
    expect(r.applied).toBe(false);
    expect(r.violations[0]).toMatch(/refusing --apply: .*2 unplaced.*1 unparseable.*--allow-unplaced/);
    expect(flattenExitCode(r)).toBe(1);
    expect(readFileSync(tree, "utf-8")).toBe(before);
    expect(readdirSync(join(dir, "sections"))).toEqual(["_sections.json"]);
  });

  describe("on a tree with every entry placed", () => {
    const ed = () => join(kb, "domains", "d", "entries");
    beforeEach(() => { for (const f of ["e3.md", "e4.md", "e5.md"]) rmSync(join(ed(), f)); });

    it("a tree file that changes between the read and the write aborts: nothing written, no backup left, exit 1", () => {
      const theirs = JSON.stringify([sec("sec-a", { entryIds: ["e1"] }), sec("sec-new")], null, 2);
      const r = flatten({ kbBase: kb, sectionsPath: tree, apply: true, onBeforeWrite: () => writeFileSync(tree, theirs) });
      expect(r.applied).toBe(false);
      expect(r.violations.join("\n")).toMatch(/tree file changed while flatten was running.*nothing was written/);
      expect(flattenExitCode(r)).toBe(1);
      expect(readFileSync(tree, "utf-8")).toBe(theirs); // the concurrent writer's tree stands
      expect(readdirSync(join(dir, "sections"))).toEqual(["_sections.json"]); // the backup that would mislead is gone
    });

    it("a live hub or curator lease refuses apply with a stop-first message; force applies", () => {
      const before = readFileSync(tree, "utf-8");
      const liveHub = () => "a running hubd holds the KB (curator lease, pid 42 on hub-host)";
      const r = flatten({ kbBase: kb, sectionsPath: tree, apply: true, liveHub });
      expect(r.violations.join("\n")).toMatch(/refusing --apply: a running hubd holds the KB.*stop hubd first \(pausing the curator is not enough: hubd holds kb-writer\.lock while running\)/);
      expect(readFileSync(tree, "utf-8")).toBe(before);
      expect(readdirSync(join(dir, "sections"))).toEqual(["_sections.json"]);
      const forced = flatten({ kbBase: kb, sectionsPath: tree, apply: true, liveHub, force: true });
      expect(forced.violations).toEqual([]);
      expect(forced.applied).toBe(true);
    });

    it("an entry listed in two sections after apply is a violation (a duplicated section id lists it twice)", () => {
      writeFileSync(tree, JSON.stringify([sec("sec-a"), sec("sec-a"), sec("sec-b"), sec("sec-c")], null, 2));
      const r = flatten({ kbBase: kb, sectionsPath: tree, apply: true });
      expect(r.violations).toContain("d: e1 is listed 2 time(s)");
      expect(flattenExitCode(r)).toBe(1);
    });

    it("an existing backup of the same name is never overwritten", () => {
      const now = () => new Date("2026-11-30T10:00:00.000Z");
      const taken = `${tree}.pre-flatten-2026-11-30T10-00-00-000Z`;
      writeFileSync(taken, "older backup");
      const r = flatten({ kbBase: kb, sectionsPath: tree, apply: true, now });
      expect(readFileSync(taken, "utf-8")).toBe("older backup");
      expect(r.backupPath).toBe(`${taken}-1`);
    });

    it("a tree file that is not valid JSON throws a clear error and changes nothing", () => {
      writeFileSync(tree, "{ not json");
      expect(() => flatten({ kbBase: kb, sectionsPath: tree })).toThrow(/is not valid JSON.*nothing was changed/);
      expect(readFileSync(tree, "utf-8")).toBe("{ not json");
    });
  });
});

describe("flatten live-hub guard paths", () => {
  const base = { sectionsGiven: true, apply: true, force: false, opsRoot: "/ops", defaultDenLocal: "/den/kb" };
  const snap = "/snap/sections/_sections.json";
  const mk = () => { const d = mkdtempSync(join(tmpdir(), "guard-")); mkdirSync(join(d, "sections"), { recursive: true }); return d; };

  it("--sections derives the den-local dir the lock is checked in, and names the lock and lease dirs", () => {
    const g = flattenGuard({ ...base, sectionsPath: snap });
    expect(g.denLocal).toBe("/snap");
    expect(g.lockPath).toBe("/snap/run/kb-writer.lock");
    expect(g.leaseDirs).toEqual(["/ops/inbox", "/ops/contributions"]);
  });

  it("a KB_DEN_LOCAL that disagrees with --sections refuses apply naming both, unless force", () => {
    const g = flattenGuard({ ...base, sectionsPath: snap, envDenLocal: "/other" });
    expect(g.refusals.join("\n")).toMatch(/KB_DEN_LOCAL \(\/other\).*\/snap/);
    expect(flattenGuard({ ...base, force: true, sectionsPath: snap, envDenLocal: "/other" }).refusals).toEqual([]);
    expect(flattenGuard({ ...base, apply: false, sectionsPath: snap, envDenLocal: "/other" }).refusals).toEqual([]);
    expect(flattenGuard({ ...base, sectionsPath: snap, envDenLocal: "/snap" }).refusals).toEqual([]);
  });

  it("apply refuses when the den-local dir has no run/ and the tree is not at <denLocal>/sections/_sections.json", () => {
    const d = mk();
    try {
      const odd = join(d, "sections", "copy.json");
      expect(flattenGuard({ ...base, sectionsPath: odd }).refusals.join("\n")).toMatch(/no run\/ dir/);
      expect(flattenGuard({ ...base, sectionsPath: join(d, "sections", "_sections.json") }).refusals).toEqual([]);
      mkdirSync(join(d, "run"));
      expect(flattenGuard({ ...base, sectionsPath: odd }).refusals).toEqual([]);
      rmSync(join(d, "run"), { recursive: true });
      expect(flattenGuard({ ...base, force: true, sectionsPath: odd }).refusals).toEqual([]);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
