import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { KbRoots } from "../shared/index.js";
import { listRetired, migrateRetiredFromVersions, planRetiredFiles, readRetired, rebuildRetiredIndex, restoreRetired, retireEntryFile } from "./index.js";

describe("retired entries store", () => {
  let root: string;
  let roots: KbRoots;
  const d = (...p: string[]) => join(roots.kbBase, "domains", "fit", ...p);
  beforeEach(() => {
    root = join(tmpdir(), `kb-retired-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    roots = { kbBase: join(root, "base"), opsRoot: join(root, "ops"), denLocal: join(root, "den") };
    mkdirSync(d("entries"), { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("restore moves a retired entry back as a live entry and drops it from RETIRED.md", () => {
    writeFileSync(d("entries", "kb-fit-aaaaaaa.md"), "---\ntitle: Pizza\nsummary: dough\n---\nbody");
    retireEntryFile(roots, "fit", "kb-fit-aaaaaaa", { reason: "merged into kb-fit-bbbbbbb", at: "2026-12-01T10:00:00.000Z" });
    expect(listRetired(roots, "fit")).toEqual([
      {
        id: "kb-fit-aaaaaaa",
        title: "Pizza",
        summary: "dough",
        retiredAt: "2026-12-01T10:00:00.000Z",
        reason: "merged into kb-fit-bbbbbbb",
        retiredInto: "kb-fit-bbbbbbb",
      },
    ]);
    expect(existsSync(d("entries", "kb-fit-aaaaaaa.md"))).toBe(false);

    expect(restoreRetired(roots, "fit", "kb-fit-aaaaaaa")).toBe(true);

    const live = readFileSync(d("entries", "kb-fit-aaaaaaa.md"), "utf-8");
    expect(live).toBe("---\ntitle: Pizza\nsummary: dough\nstatus: live\n---\nbody");
    expect(readRetired(roots, "fit", "kb-fit-aaaaaaa")).toBeNull();
    expect(existsSync(d("RETIRED.md"))).toBe(false);
    expect(restoreRetired(roots, "fit", "kb-fit-aaaaaaa")).toBe(false);
  });

  it("migration indexes entries retired into versions/ before retired/ existed; a dry run writes nothing and a second run changes nothing", () => {
    mkdirSync(d("versions", "kb-fit-aaaaaaa"), { recursive: true });
    writeFileSync(
      d("versions", "kb-fit-aaaaaaa", "2026-10-22T17-01-31.042Z-retired.md"),
      '---\nretired: "merged into kb-fit-bbbbbbb"\nretiredInto: kb-fit-bbbbbbb\ntitle: Old\nsummary: was here\n---\nbody',
    );
    writeFileSync(d("versions", "kb-fit-aaaaaaa", "2026-10-01T00-00-00.000Z.md"), "---\ntitle: Old\n---\nolder");
    mkdirSync(d("versions", "kb-fit-ccccccc"), { recursive: true });
    writeFileSync(d("versions", "kb-fit-ccccccc", "2026-10-01T00-00-00.000Z.md"), "---\ntitle: edited, never retired\n---\nx");

    expect(migrateRetiredFromVersions(roots, "fit", { dryRun: true })).toEqual([
      { domain: "fit", entryId: "kb-fit-aaaaaaa", from: "versions/kb-fit-aaaaaaa/2026-10-22T17-01-31.042Z-retired.md", written: false },
    ]);
    expect(existsSync(d("retired"))).toBe(false);

    expect(migrateRetiredFromVersions(roots, "fit")).toHaveLength(1);
    expect(listRetired(roots, "fit")).toEqual([
      {
        id: "kb-fit-aaaaaaa",
        title: "Old",
        summary: "was here",
        retiredAt: "2026-10-22T17:01:31.042Z",
        reason: "merged into kb-fit-bbbbbbb",
        retiredInto: "kb-fit-bbbbbbb",
      },
    ]);
    const first = readFileSync(d("retired", "kb-fit-aaaaaaa.md"), "utf-8");
    expect(first.match(/^status: retired$/gm)).toHaveLength(1);

    expect(migrateRetiredFromVersions(roots, "fit")).toEqual([]);
    expect(readFileSync(d("retired", "kb-fit-aaaaaaa.md"), "utf-8")).toBe(first);
  });

  it("retire then restore keeps the entry's own keys, including its own reason: line", () => {
    const text = "---\ntitle: Pizza\nreason: because dough\nanchor: work-fit-AbC1234\nstatus: live\n---\nbody";
    writeFileSync(d("entries", "kb-fit-aaaaaaa.md"), text);
    retireEntryFile(roots, "fit", "kb-fit-aaaaaaa", { reason: "user deleted" });
    const retired = readRetired(roots, "fit", "kb-fit-aaaaaaa")!;
    expect(retired).toContain("reason: because dough");
    expect(retired).toContain("anchor: work-fit-AbC1234");
    expect(listRetired(roots, "fit")[0]!.reason).toBe("user deleted");
    restoreRetired(roots, "fit", "kb-fit-aaaaaaa");
    expect(readFileSync(d("entries", "kb-fit-aaaaaaa.md"), "utf-8")).toBe(text);
  });

  it("rebuildRetiredIndex repairs a RETIRED.md left stale by a crash after the entry file was removed", () => {
    writeFileSync(d("entries", "kb-fit-aaaaaaa.md"), "---\ntitle: Pizza\nsummary: dough\n---\nbody");
    retireEntryFile(roots, "fit", "kb-fit-aaaaaaa", { reason: "x" });
    writeFileSync(d("RETIRED.md"), "# fit - retired entries\n\n0 retired entries.\n");
    rebuildRetiredIndex(roots, "fit");
    expect(readFileSync(d("RETIRED.md"), "utf-8")).toContain("[[kb-fit-aaaaaaa|Pizza]]");
  });

  it("a retire re-run with both files present finishes the move and keeps the first retiredAt", () => {
    writeFileSync(d("entries", "kb-fit-aaaaaaa.md"), "---\ntitle: Pizza\n---\nbody");
    retireEntryFile(roots, "fit", "kb-fit-aaaaaaa", { reason: "x", at: "2026-12-01T10:00:00.000Z" });
    writeFileSync(d("entries", "kb-fit-aaaaaaa.md"), "---\ntitle: Pizza\n---\nbody"); // a crash left the live file behind
    retireEntryFile(roots, "fit", "kb-fit-aaaaaaa", { reason: "x", at: "2026-12-02T10:00:00.000Z" });
    expect(existsSync(d("entries", "kb-fit-aaaaaaa.md"))).toBe(false);
    expect(listRetired(roots, "fit")[0]!.retiredAt).toBe("2026-12-01T10:00:00.000Z");
  });

  it("restore refuses when a live entry has the id or holds the same anchor", () => {
    writeFileSync(d("entries", "kb-fit-aaaaaaa.md"), "---\ntitle: A\nanchor: work-fit-AbC1234\n---\nbody");
    retireEntryFile(roots, "fit", "kb-fit-aaaaaaa", { reason: "x" });
    writeFileSync(d("entries", "kb-fit-bbbbbbb.md"), "---\ntitle: B\nanchor: work-fit-AbC1234\n---\nbody");
    expect(() => restoreRetired(roots, "fit", "kb-fit-aaaaaaa")).toThrow(/anchor work-fit-AbC1234.*kb-fit-bbbbbbb/);
    expect(readRetired(roots, "fit", "kb-fit-aaaaaaa")).not.toBeNull();
    writeFileSync(d("entries", "kb-fit-aaaaaaa.md"), "---\ntitle: other\n---\nbody");
    expect(() => restoreRetired(roots, "fit", "kb-fit-aaaaaaa")).toThrow(/a live entry has that id/);
  });

  it("a restore that crashed after writing the live file finishes on the next call", () => {
    writeFileSync(d("entries", "kb-fit-aaaaaaa.md"), "---\ntitle: A\nsummary: s\n---\nbody");
    retireEntryFile(roots, "fit", "kb-fit-aaaaaaa", { reason: "x" });
    writeFileSync(d("entries", "kb-fit-aaaaaaa.md"), "---\ntitle: A\nsummary: s\nstatus: live\n---\nbody"); // the live write landed, the cleanup did not
    expect(restoreRetired(roots, "fit", "kb-fit-aaaaaaa")).toBe(true);
    expect(readRetired(roots, "fit", "kb-fit-aaaaaaa")).toBeNull();
    expect(existsSync(d("RETIRED.md"))).toBe(false);
  });

  it("planRetiredFiles merges the new entries into the domain's existing RETIRED.md rows", () => {
    writeFileSync(d("entries", "kb-fit-aaaaaaa.md"), "---\ntitle: First\nsummary: one\n---\nbody");
    retireEntryFile(roots, "fit", "kb-fit-aaaaaaa", { reason: "x" });
    const plan = planRetiredFiles(roots, "fit", [{ entryId: "kb-fit-bbbbbbb", text: "---\ntitle: Second\nsummary: two\n---\nbody" }], { reason: "y" });
    expect(plan.files.map((f) => f.path)).toEqual(["retired/kb-fit-bbbbbbb.md"]);
    expect(plan.indexText).toContain("[[kb-fit-aaaaaaa|First]] \u2014 one");
    expect(plan.indexText).toContain("[[kb-fit-bbbbbbb|Second]] \u2014 two");
  });

  it("migration skips, and reports, a snapshot whose anchor a live entry holds", () => {
    mkdirSync(d("versions", "kb-fit-aaaaaaa"), { recursive: true });
    writeFileSync(d("versions", "kb-fit-aaaaaaa", "2026-10-22T17-01-31.042Z-retired.md"), "---\ntitle: Old\nanchor: work-fit-AbC1234\n---\nbody");
    writeFileSync(d("entries", "kb-fit-bbbbbbb.md"), "---\ntitle: New\nanchor: work-fit-AbC1234\n---\nbody");
    expect(migrateRetiredFromVersions(roots, "fit")).toEqual([
      {
        domain: "fit",
        entryId: "kb-fit-aaaaaaa",
        from: "versions/kb-fit-aaaaaaa/2026-10-22T17-01-31.042Z-retired.md",
        written: false,
        skipped: "anchor work-fit-AbC1234 is held by kb-fit-bbbbbbb",
      },
    ]);
    expect(existsSync(d("retired"))).toBe(false);
  });
});
