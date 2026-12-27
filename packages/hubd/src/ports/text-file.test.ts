import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTextFilePort } from "./text-file.js";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hubd-textfile-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("text file port", () => {
  it("writes the exact bytes it is given and leaves no temp file behind", async () => {
    const p = createTextFilePort();
    await p.writeAtomic(join(dir, "a.json"), '{"x":1}');
    expect(readFileSync(join(dir, "a.json"), "utf8")).toBe('{"x":1}');
    expect(await p.read(join(dir, "a.json"))).toBe('{"x":1}');
    expect(readdirSync(dir)).toEqual(["a.json"]);
  });

  it("reads a missing file as undefined but rethrows any other error", async () => {
    const p = createTextFilePort();
    expect(await p.read(join(dir, "nope"))).toBeUndefined();
    mkdirSync(join(dir, "d"));
    await expect(p.read(join(dir, "d"))).rejects.toMatchObject({ code: "EISDIR" });
  });

  it("creates nested directories, and lists a missing directory as empty", async () => {
    const p = createTextFilePort();
    await p.ensureDir(join(dir, "a", "b"));
    expect(statSync(join(dir, "a", "b")).isDirectory()).toBe(true);
    expect(await p.list(join(dir, "a"))).toEqual(["b"]);
    expect(await p.list(join(dir, "missing"))).toEqual([]);
  });

  it("renames a file and removes one, treating a missing file as removed", async () => {
    const p = createTextFilePort();
    writeFileSync(join(dir, "a"), "x");
    await p.rename(join(dir, "a"), join(dir, "b"));
    expect(readdirSync(dir)).toEqual(["b"]);
    await p.remove(join(dir, "b"));
    await p.remove(join(dir, "b"));
    expect(readdirSync(dir)).toEqual([]);
  });

  it("removeTree removes a directory tree and ignores a missing one", async () => {
    const p = createTextFilePort();
    mkdirSync(join(dir, "x", "y"), { recursive: true });
    await p.removeTree(join(dir, "x"));
    await p.removeTree(join(dir, "x"));
    expect(readdirSync(dir)).toEqual([]);
  });

  it("listIfExists lists a directory, answers undefined for a missing one and rethrows other errors", async () => {
    const p = createTextFilePort();
    writeFileSync(join(dir, "f"), "x");
    expect(await p.listIfExists(dir)).toEqual(["f"]);
    expect(await p.listIfExists(join(dir, "nope"))).toBeUndefined();
    await expect(p.listIfExists(join(dir, "f"))).rejects.toThrow();
  });

  it("stat answers mtime and size and rejects for a missing path", async () => {
    const p = createTextFilePort();
    writeFileSync(join(dir, "f"), "abcd");
    expect((await p.stat(join(dir, "f"))).size).toBe(4);
    await expect(p.stat(join(dir, "nope"))).rejects.toThrow(/ENOENT/);
  });

  it("writeViaTmp writes the exact text through <path>.tmp, leaves no tmp, and keeps the tmp when the rename fails", async () => {
    const p = createTextFilePort();
    await p.writeViaTmp(join(dir, "f.json"), "{}\n");
    expect(readFileSync(join(dir, "f.json"), "utf8")).toBe("{}\n");
    expect(readdirSync(dir)).toEqual(["f.json"]);
    mkdirSync(join(dir, "d"));
    await expect(p.writeViaTmp(join(dir, "d"), "x")).rejects.toThrow();
    expect(readFileSync(join(dir, "d.tmp"), "utf8")).toBe("x");
  });
});
