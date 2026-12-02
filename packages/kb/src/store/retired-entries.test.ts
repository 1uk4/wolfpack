import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { KbRoots } from "../shared/index.js";
import { listRetired, migrateRetiredFromVersions, readRetired, restoreRetired, retireEntryFile } from "./index.js";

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
    expect(listRetired(roots, "fit")).toEqual([{ id: "kb-fit-aaaaaaa", title: "Pizza", summary: "dough", retiredAt: "2026-12-01T10:00:00.000Z", reason: "merged into kb-fit-bbbbbbb", retiredInto: "kb-fit-bbbbbbb" }]);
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
    writeFileSync(d("versions", "kb-fit-aaaaaaa", "2026-10-22T17-01-31.042Z-retired.md"), '---\nretired: "merged into kb-fit-bbbbbbb"\nretiredInto: kb-fit-bbbbbbb\ntitle: Old\nsummary: was here\n---\nbody');
    writeFileSync(d("versions", "kb-fit-aaaaaaa", "2026-10-01T00-00-00.000Z.md"), "---\ntitle: Old\n---\nolder");
    mkdirSync(d("versions", "kb-fit-ccccccc"), { recursive: true });
    writeFileSync(d("versions", "kb-fit-ccccccc", "2026-10-01T00-00-00.000Z.md"), "---\ntitle: edited, never retired\n---\nx");

    expect(migrateRetiredFromVersions(roots, "fit", { dryRun: true })).toEqual([{ domain: "fit", entryId: "kb-fit-aaaaaaa", from: "versions/kb-fit-aaaaaaa/2026-10-22T17-01-31.042Z-retired.md", written: false }]);
    expect(existsSync(d("retired"))).toBe(false);

    expect(migrateRetiredFromVersions(roots, "fit")).toHaveLength(1);
    expect(listRetired(roots, "fit")).toEqual([{ id: "kb-fit-aaaaaaa", title: "Old", summary: "was here", retiredAt: "2026-10-22T17:01:31.042Z", reason: "merged into kb-fit-bbbbbbb", retiredInto: "kb-fit-bbbbbbb" }]);
    const first = readFileSync(d("retired", "kb-fit-aaaaaaa.md"), "utf-8");
    expect(first.match(/^status: retired$/gm)).toHaveLength(1);

    expect(migrateRetiredFromVersions(roots, "fit")).toEqual([]);
    expect(readFileSync(d("retired", "kb-fit-aaaaaaa.md"), "utf-8")).toBe(first);
  });
});
