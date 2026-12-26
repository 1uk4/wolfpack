/** store/entries — the entry-file primitives curate and read use instead of touching entries/ themselves. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { KbRoots } from "../shared/index.js";
import { entriesDirStamp, entryFileSize, hasEntriesDir, listDomainDirs, listEntries, listEntryIds, readEntryFile, writeEntryFile } from "./index.js";

let tmp: string;
let roots: KbRoots;
const eDir = (d: string) => join(tmp, "kb", "domains", d, "entries");

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "store-entries-"));
  roots = { kbBase: join(tmp, "kb"), opsRoot: join(tmp, "ops"), denLocal: join(tmp, "den") };
  mkdirSync(eDir("alpha"), { recursive: true });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("store entries", () => {
  it("lists entry ids sorted, only .md files, optionally without dot files; a missing domain has none", () => {
    for (const f of ["b.md", "a.md", ".hidden.md", "notes.txt"]) writeFileSync(join(eDir("alpha"), f), "x");
    expect(listEntryIds(roots, "alpha")).toEqual([".hidden", "a", "b"]);
    expect(listEntryIds(roots, "alpha", { skipDotFiles: true })).toEqual(["a", "b"]);
    expect(listEntryIds(roots, "nope")).toEqual([]);
  });

  it("reads an entry's markdown and gives null for an absent entry or domain", () => {
    writeFileSync(join(eDir("alpha"), "a.md"), "---\nid: a\n---\nbody");
    expect(readEntryFile(roots, "alpha", "a")).toBe("---\nid: a\n---\nbody");
    expect(readEntryFile(roots, "alpha", "missing")).toBeNull();
    expect(readEntryFile(roots, "nope", "a")).toBeNull();
  });

  it("lists entries with their markdown and skips one that vanishes between the listing and the read", () => {
    writeFileSync(join(eDir("alpha"), "a.md"), "A");
    symlinkSync(join(tmp, "gone"), join(eDir("alpha"), "b.md")); // listed, but its read fails with ENOENT
    writeFileSync(join(eDir("alpha"), "c.md"), "C");
    expect(listEntries(roots, "alpha")).toEqual([
      { id: "a", markdown: "A" },
      { id: "c", markdown: "C" },
    ]);
  });

  it("writes an entry file in place, leaving no temp file behind", () => {
    writeEntryFile(roots, "alpha", "a", "one");
    writeEntryFile(roots, "alpha", "a", "two");
    expect(readFileSync(join(eDir("alpha"), "a.md"), "utf-8")).toBe("two");
    expect(listEntryIds(roots, "alpha")).toEqual(["a"]);
    expect(readdirSync(eDir("alpha"))).toEqual(["a.md"]);
  });

  it("lists domain directories sorted, ignoring files, and none when there is no domains dir", () => {
    mkdirSync(join(tmp, "kb", "domains", "beta"));
    writeFileSync(join(tmp, "kb", "domains", "stray.txt"), "x");
    expect(listDomainDirs(roots)).toEqual(["alpha", "beta"]);
    expect(listDomainDirs({ ...roots, kbBase: join(tmp, "empty") })).toEqual([]);
  });

  describe.skipIf(process.getuid?.() === 0)("an error other than a missing file is not swallowed", () => {
    afterEach(() => chmodSync(eDir("alpha"), 0o755));

    it("propagates a permission error from reads, listings, sizes, stamps and dir checks instead of reporting absence", () => {
      writeFileSync(join(eDir("alpha"), "a.md"), "A");
      chmodSync(eDir("alpha"), 0o000);
      expect(() => readEntryFile(roots, "alpha", "a")).toThrow(/EACCES/);
      expect(() => listEntryIds(roots, "alpha")).toThrow(/EACCES/);
      expect(() => listEntries(roots, "alpha")).toThrow(/EACCES/);
      expect(() => entryFileSize(roots, "alpha", "a")).toThrow(/EACCES/);
      expect(() => entriesDirStamp(roots, "alpha")).not.toThrow(); // the dir itself is statable
      chmodSync(join(tmp, "kb", "domains"), 0o000);
      try {
        expect(() => entriesDirStamp(roots, "alpha")).toThrow(/EACCES/);
        expect(() => hasEntriesDir(roots, "alpha")).toThrow(/EACCES/);
        expect(() => listDomainDirs(roots)).toThrow(/EACCES/);
      } finally {
        chmodSync(join(tmp, "kb", "domains"), 0o755);
      }
    });
  });
});
