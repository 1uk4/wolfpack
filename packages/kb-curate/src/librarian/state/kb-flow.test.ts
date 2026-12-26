import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import { entriesDir, domainIndex, unclassifiedDir } from "@wolfpack/kb-store/shared";
import { readDeclaredDomains, isDeclared, renderDomainIndex } from "../produce/domains.js";

let root: string;
let roots: KbRoots;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kb-flow-"));
  roots = {
    kbBase: join(root, "knowledge", "base"),
    opsRoot: join(root, "librarian"),
    denLocal: join(root, "den", "kb"),
  };
  mkdirSync(roots.kbBase, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("declared-domain gate", () => {
  it("returns null without workspaces.json (runSweepTick then skips; a bare sweep() is unconstrained)", () => {
    expect(readDeclaredDomains(roots)).toBeNull();
    expect(isDeclared(null, "anything")).toBe(true);
  });

  it("reads declared names and gates undeclared", () => {
    writeFileSync(
      join(roots.kbBase, "workspaces.json"),
      JSON.stringify({
        workspaces: [
          { name: "wolfpack", label: "Wolfpack" },
          { name: "acme", label: "Acme" },
        ],
      }),
    );
    const declared = readDeclaredDomains(roots)!;
    expect([...declared].sort()).toEqual(["acme", "wolfpack"]);
    expect(isDeclared(declared, "wolfpack")).toBe(true);
    expect(isDeclared(declared, "personal")).toBe(false);
  });
});

describe("renderDomainIndex", () => {
  it("builds a catalog from entry frontmatter", () => {
    const dir = entriesDir(roots, "wolfpack");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "kb-wolfpack-aaa.md"), "---\ntitle: Alpha\nsummary: first thing\nsubcategory: core\n---\nbody\n");
    writeFileSync(join(dir, "kb-wolfpack-bbb.md"), "---\ntitle: Beta\nsummary: second thing\n---\nbody\n");
    renderDomainIndex(roots, "wolfpack");
    const idx = readFileSync(domainIndex(roots, "wolfpack"), "utf-8");
    expect(idx).toContain("2 entries");
    expect(idx).toContain("- [[kb-wolfpack-aaa|Alpha]] _(core)_ — first thing");
    expect(idx).toContain("- [[kb-wolfpack-bbb|Beta]] — second thing");
  });

  it("falls back to the lede paragraph and caps the summary to one line", () => {
    const dir = entriesDir(roots, "wolfpack");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "kb-wolfpack-ccc.md"), "---\ntitle: Gamma\n---\n\n# Gamma\n\nFirst lede line.\nSecond lede line.\n\nNext paragraph.\n");
    writeFileSync(join(dir, "kb-wolfpack-ddd.md"), `---\ntitle: Delta\n---\n\n# Delta\n\n${"long ".repeat(100)}\n`);
    renderDomainIndex(roots, "wolfpack");
    const lines = readFileSync(domainIndex(roots, "wolfpack"), "utf-8").split("\n");
    expect(lines).toContain("- [[kb-wolfpack-ccc|Gamma]] — First lede line. Second lede line.");
    const delta = lines.find((l) => l.includes("kb-wolfpack-ddd"))!;
    expect(delta.length).toBeLessThan(260);
    expect(delta.endsWith("…")).toBe(true);
  });
});

describe("unclassified quarantine path", () => {
  it("quarantine dir is outside any domain folder (never mirrored)", () => {
    const q = unclassifiedDir(roots);
    expect(q).toBe(join(roots.kbBase, "_unclassified"));
    expect(q.includes(`${join("domains")}/`)).toBe(false);
  });
});
