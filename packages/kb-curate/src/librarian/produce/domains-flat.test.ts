import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { renderDomainDigest } from "./domains.js";
import { buildFlatKb } from "../state/flat-fixture.js";
import { entriesDir, type KbRoots } from "@wolfpack/kb-store/shared";

let root: string;
let roots: KbRoots;
beforeEach(() => {
  root = join(tmpdir(), `kb-dflat-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  roots = { kbBase: join(root, "base"), opsRoot: join(root, "ops"), denLocal: join(root, "den") };
  mkdirSync(entriesDir(roots, "fit"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("renderDomainDigest on a flat KB (no section: lines)", () => {
  it("places entries by _sections.json and shows unplaced entries in an Unplaced bucket instead of dropping them", () => {
    buildFlatKb(roots, {
      domain: "fit",
      sections: [
        { id: "s1", entries: ["a", "b"] },
        { id: "s2", parent: "s1", entries: ["c"] },
      ],
      unplaced: ["lost"],
    });
    renderDomainDigest(roots, "fit");
    const d = JSON.parse(readFileSync(join(roots.kbBase, "domains", "fit", "_digest.json"), "utf-8"));
    const top = d.sections.map((s: { sectionId: string; entryIds: string[]; children: Array<{ sectionId: string; entryIds: string[] }> }) => [
      s.sectionId,
      s.entryIds,
      s.children.map((c) => [c.sectionId, c.entryIds]),
    ]);
    expect(top).toEqual([
      ["s1", ["a", "b"], [["s2", ["c"]]]],
      ["sec-fit-unplaced", ["lost"], []],
    ]);
  });
});
