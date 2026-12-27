import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { membershipOf, digestMembership, sectionsFile, scanEntryIds, readSections, syncEntryIds } from "@wolfpack/kb-store/store";
import { buildFlatKb } from "../state/flat-fixture.js";
import { entriesDir, type KbRoots } from "@wolfpack/kb-store/shared";

let root: string;
let roots: KbRoots;
beforeEach(() => {
  root = join(tmpdir(), `kb-mof-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  roots = { kbBase: join(root, "base"), opsRoot: join(root, "ops"), denLocal: join(root, "den") };
  mkdirSync(entriesDir(roots, "fit"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("membershipOf", () => {
  it("a listed entry wins over a conflicting section: line, an unlisted one resolves via its line, one with neither is unplaced and kept", () => {
    buildFlatKb(roots, {
      domain: "fit",
      sections: [
        { id: "s1", entries: ["a"] },
        { id: "s2", entries: ["b"] },
      ],
      withLine: [
        { id: "a", line: "s2" },
        { id: "legacy", line: "s2" },
      ],
      unplaced: ["lost"],
    });
    // `a` is listed in s1 but carries section: s2; `legacy` is listed nowhere; `lost` has neither
    const m = membershipOf(roots, "fit");
    expect(Object.fromEntries(m.map)).toEqual({ a: "s1", b: "s2", legacy: "s2" });
    expect(m.unplaced).toEqual(["lost"]);
  });

  it("a stale section: line naming a section no longer in the tree resolves as unplaced, not a dangling id", () => {
    buildFlatKb(roots, { domain: "fit", sections: [{ id: "s1", entries: ["a"] }], withLine: [{ id: "stale", line: "sec-gone" }] });
    const m = membershipOf(roots, "fit");
    expect(Object.fromEntries(m.map)).toEqual({ a: "s1" });
    expect(m.unplaced).toEqual(["stale"]);
  });

  it("a rescan reports an entry whose only section is gone as unplaced instead of keying it under the missing section", () => {
    buildFlatKb(roots, { domain: "fit", sections: [{ id: "s1", entries: ["a"] }], withLine: [{ id: "stale", line: "sec-gone" }] });
    const tree = readSections(roots);
    const unplaced = new Set<string>();
    const scan = scanEntryIds(roots, "fit", tree, "listed", undefined, unplaced);
    expect(Object.fromEntries(scan)).toEqual({ s1: ["a"] });
    expect([...unplaced]).toEqual(["stale"]);
    syncEntryIds(roots, tree, ["fit"]);
    expect(tree[0]!.entryIds).toEqual(["a"]); // nothing is listed under a section that does not exist
  });

  it("entry files of a flat KB carry no section: line, and _sections.json stays a bare array", () => {
    buildFlatKb(roots, { domain: "fit", sections: [{ id: "s1", entries: ["a"] }] });
    expect(readFileSync(join(entriesDir(roots, "fit"), "a.md"), "utf-8")).not.toMatch(/^section:/m);
    expect(Array.isArray(JSON.parse(readFileSync(sectionsFile(roots), "utf-8")))).toBe(true);
  });
});

describe("digestMembership", () => {
  it("maps entries of nested sections and the Other-topics fold to their section", () => {
    const m = digestMembership({
      sections: [
        { sectionId: "p", entryIds: ["a"], children: [{ sectionId: "c", entryIds: ["b"] }] },
        { sectionId: "sec-fit-other", entryIds: ["z"] },
      ],
    });
    expect(Object.fromEntries(m)).toEqual({ a: "p", b: "c", z: "sec-fit-other" });
  });
});
