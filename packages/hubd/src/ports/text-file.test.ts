import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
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
});
