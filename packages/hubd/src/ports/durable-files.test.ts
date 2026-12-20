import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDurableFilesPort } from "./durable-files.js";

const p = createDurableFilesPort();
let dir = "";
let oldUmask = 0;
beforeEach(() => {
  oldUmask = process.umask(0);
  dir = mkdtempSync(join(tmpdir(), "durable-files-"));
});
afterEach(() => {
  process.umask(oldUmask);
  rmSync(dir, { recursive: true, force: true });
});

describe("durable files port", () => {
  it("writeDurable creates parents, writes exact bytes at 0644 and leaves no tmp; removeDurable of a missing file is silent", () => {
    const f = join(dir, "a", "b", "x.md");
    p.writeDurable(f, "héllo\n");
    expect(readFileSync(f).toString("hex")).toBe("68c3a96c6c6f0a");
    expect(statSync(f).mode & 0o777).toBe(0o644);
    expect(statSync(join(dir, "a", "b")).mode & 0o777).toBe(0o777);
    expect(readdirSync(join(dir, "a", "b"))).toEqual(["x.md"]);
    p.removeDurable(f);
    p.removeDurable(f);
    expect(readdirSync(join(dir, "a", "b"))).toEqual([]);
  });

  it("fsyncDir tolerates a missing directory, fsyncPath does not", () => {
    p.fsyncDir(join(dir, "missing"));
    expect(() => p.fsyncPath(join(dir, "missing"))).toThrow(/ENOENT/);
  });

  it("ledger primitives: size, read at an offset, truncate", () => {
    const f = join(dir, "l.jsonl");
    expect(p.size(f)).toBeUndefined();
    writeFileSync(f, "abcdef");
    expect(p.size(f)).toBe(6);
    expect(p.readAt(f, 2, 3).toString()).toBe("cde");
    p.truncate(f, 2);
    expect(readFileSync(f, "utf8")).toBe("ab");
  });

  it("lstat does not follow symlinks and is undefined for a missing path; mtimeMs is undefined for a missing path", () => {
    writeFileSync(join(dir, "f"), "x");
    symlinkSync(join(dir, "f"), join(dir, "s"));
    expect(p.lstat(join(dir, "s"))).toEqual({ isSymbolicLink: true, isDirectory: false, isFile: false });
    expect(p.lstat(join(dir, "f"))).toEqual({ isSymbolicLink: false, isDirectory: false, isFile: true });
    expect(p.lstat(join(dir, "none"))).toBeUndefined();
    expect(p.mtimeMs(join(dir, "none"))).toBeUndefined();
  });

  it("writeFile applies the mode and link refuses an existing target with EEXIST", () => {
    p.writeFile(join(dir, "a"), "one", 0o600);
    expect(statSync(join(dir, "a")).mode & 0o777).toBe(0o600);
    p.link(join(dir, "a"), join(dir, "b"));
    expect(() => p.link(join(dir, "a"), join(dir, "b"))).toThrow(/EEXIST/);
  });
});
