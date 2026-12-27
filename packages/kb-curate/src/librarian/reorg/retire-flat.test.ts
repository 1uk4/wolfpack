import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pruneEmptySections } from "./retire.js";
import { readSections } from "@wolfpack/kb-store/store";
import { buildFlatKb } from "../state/flat-fixture.js";
import { entriesDir, type KbRoots } from "@wolfpack/kb-store/shared";

let root: string;
let roots: KbRoots;
beforeEach(() => {
  root = join(tmpdir(), `kb-rflat-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  roots = { kbBase: join(root, "base"), opsRoot: join(root, "ops"), denLocal: join(root, "den") };
  mkdirSync(entriesDir(roots, "fit"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("pruneEmptySections on a flat KB (no section: lines)", () => {
  it("keeps a section that _sections.json lists entries for and prunes the one that is really empty", () => {
    buildFlatKb(roots, {
      domain: "fit",
      sections: [
        { id: "s1", entries: ["a"] },
        { id: "s2", entries: [] },
      ],
    });
    const removed = pruneEmptySections(roots, "fit", new Set(["s1", "s2"]));
    expect(removed).toEqual(["s2"]);
    expect(readSections(roots).map((s) => String(s.id))).toEqual(["s1"]);
  });
});
