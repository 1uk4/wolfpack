import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSyncFilePort } from "./sync-files.js";

let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "hubd-syncfiles-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("sync file port", () => {
  it("writes a secret with mode 0600 under a new directory, exact bytes, no temp file left", () => {
    createSyncFilePort().writeSecretSync(join(dir, "a", "k.json"), '{"x":1}');
    expect(readFileSync(join(dir, "a", "k.json"), "utf8")).toBe('{"x":1}');
    expect(statSync(join(dir, "a", "k.json")).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(dir, "a"))).toEqual(["k.json"]);
  });

  it("reads a missing file as undefined but rethrows any other error", () => {
    const p = createSyncFilePort();
    writeFileSync(join(dir, "f"), "hi");
    expect(p.readSync(join(dir, "f"))).toBe("hi");
    expect(p.readSync(join(dir, "nope"))).toBeUndefined();
    mkdirSync(join(dir, "d"));
    expect(() => p.readSync(join(dir, "d"))).toThrow(/EISDIR/);
  });

  it("lists names, throws on a missing directory, and reports exists and stat", () => {
    const p = createSyncFilePort();
    writeFileSync(join(dir, "f"), "abc");
    expect(p.listSync(dir)).toEqual(["f"]);
    expect(() => p.listSync(join(dir, "nope"))).toThrow(/ENOENT/);
    expect(p.exists(join(dir, "f"))).toBe(true);
    expect(p.exists(join(dir, "nope"))).toBe(false);
    expect(p.stat(join(dir, "f"))?.size).toBe(3);
    expect(p.stat(join(dir, "nope"))).toBeUndefined();
  });
});
