import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createB5FilesPort } from "./b5-files.js";

const tmp: string[] = [];
afterEach(() => { while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true }); });

describe("b5 files port", () => {
  it("reads, lists and checks files, and rejects on a missing path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "b5-")); tmp.push(dir);
    writeFileSync(join(dir, "a.txt"), "héllo");
    const p = createB5FilesPort();
    expect(p.readTextSync(join(dir, "a.txt"))).toBe("héllo");
    expect(p.exists(join(dir, "a.txt"))).toBe(true);
    expect(p.exists(join(dir, "b.txt"))).toBe(false);
    expect(p.listDirSync(dir)).toEqual(["a.txt"]);
    expect(await p.listDir(dir)).toEqual(["a.txt"]);
    expect(() => p.readTextSync(join(dir, "b.txt"))).toThrow(/ENOENT/);
    await expect(p.listDir(join(dir, "none"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("removes a tree, sync or async, and ignores a missing one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "b5-")); tmp.push(dir);
    mkdirSync(join(dir, "x", "y"), { recursive: true });
    mkdirSync(join(dir, "z", "y"), { recursive: true });
    const p = createB5FilesPort();
    p.removeTreeSync(join(dir, "x"));
    await p.removeTree(join(dir, "z"));
    p.removeTreeSync(join(dir, "x"));
    await p.removeTree(join(dir, "z"));
    expect(p.listDirSync(dir)).toEqual([]);
  });
});
