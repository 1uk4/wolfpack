import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFileOpsPort } from "./file-ops.js";

let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "hubd-fileops-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("file ops port", () => {
  it("renames a file and removes one, treating a missing file as removed", async () => {
    const p = createFileOpsPort();
    writeFileSync(join(dir, "a"), "x");
    await p.rename(join(dir, "a"), join(dir, "b"));
    expect(readdirSync(dir)).toEqual(["b"]);
    await p.remove(join(dir, "b"));
    await p.remove(join(dir, "b"));
    expect(readdirSync(dir)).toEqual([]);
  });

  it("lists a directory, answers undefined for a missing one and rethrows other errors", async () => {
    const p = createFileOpsPort();
    writeFileSync(join(dir, "f"), "x");
    expect(await p.listIfExists(dir)).toEqual(["f"]);
    expect(await p.listIfExists(join(dir, "nope"))).toBeUndefined();
    await expect(p.listIfExists(join(dir, "f"))).rejects.toThrow();
  });
});
