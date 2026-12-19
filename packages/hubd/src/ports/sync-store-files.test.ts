import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSyncStoreFilesPort } from "./sync-store-files.js";

let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "hubd-syncfiles-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("sync files port", () => {
  it("writes through a temp file into a new directory with the default mode, and reads it back", () => {
    const p = createSyncStoreFilesPort();
    const f = join(dir, "a", "b.json");
    expect(p.readIfExists(f)).toBeUndefined();
    p.writeViaTmp(f, "x");
    expect(p.readIfExists(f)).toBe("x");
    expect(readFileSync(f, "utf8")).toBe("x");
    expect(statSync(f).mode & 0o777).toBe(0o666 & ~process.umask());
    expect(readdirSync(join(dir, "a"))).toEqual(["b.json"]);
  });

  it("lists, stats and removes files, and throws for a missing one", () => {
    const p = createSyncStoreFilesPort();
    writeFileSync(join(dir, "f"), "x");
    expect(p.list(dir)).toEqual(["f"]);
    expect(Math.abs(p.mtimeMs(join(dir, "f")) - statSync(join(dir, "f")).mtimeMs)).toBe(0);
    p.remove(join(dir, "f"));
    expect(() => p.remove(join(dir, "f"))).toThrow();
    expect(() => p.list(join(dir, "none"))).toThrow();
  });

  it("reports a change in a watched directory until closed", async () => {
    const p = createSyncStoreFilesPort();
    const seen: Array<string | null | undefined> = [];
    const close = p.watchDir(dir, (n) => seen.push(n));
    writeFileSync(join(dir, "w"), "x");
    const end = Date.now() + 3000;
    while (!seen.includes("w") && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
    close();
    expect(seen).toContain("w");
  });
});
