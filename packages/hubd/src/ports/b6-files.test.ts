import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createB6FilesPort } from "./b6-files.js";

let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "hubd-b6-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const p = createB6FilesPort();

describe("b6 files port", () => {
  it("reads a missing file as undefined but rethrows any other error", () => {
    expect(p.readSync(join(dir, "nope"))).toBeUndefined();
    writeFileSync(join(dir, "a"), "x\n");
    expect(p.readSync(join(dir, "a"))).toBe("x\n");
    mkdirSync(join(dir, "d"));
    expect(() => p.readSync(join(dir, "d"))).toThrow(expect.objectContaining({ code: "EISDIR" }));
  });

  it("appends the exact text with mode 0600 on creation and keeps what is there", () => {
    const f = join(dir, "n", "f.jsonl");
    p.ensureDirSync(join(dir, "n"));
    p.appendSync(f, "a\n", 0o600);
    p.appendSync(f, "b\n", 0o600);
    expect(readFileSync(f, "utf8")).toBe("a\nb\n");
    expect(statSync(f).mode & 0o777).toBe(0o600);
  });

  it("replaces a file with the exact text at mode 0600, even over a stale wide tmp, and leaves no tmp", () => {
    const f = join(dir, "f");
    writeFileSync(f, "old");
    writeFileSync(`${f}.tmp`, "stale");
    chmodSync(`${f}.tmp`, 0o644);
    p.replaceSync(f, "new\n", 0o600);
    expect(readFileSync(f, "utf8")).toBe("new\n");
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["f"]);
  });

  it("chmods, stats and renames", async () => {
    const f = join(dir, "f");
    writeFileSync(f, "abc");
    p.chmodSync(f, 0o600);
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(p.stat(f)?.size).toBe(3);
    expect(p.stat(join(dir, "nope"))).toBeUndefined();
    await p.rename(f, join(dir, "g"));
    expect(readdirSync(dir)).toEqual(["g"]);
  });
});
