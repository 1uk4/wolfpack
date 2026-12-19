import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSyncFilePort } from "./sync-files.js";

let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "hubd-syncfiles-")); });
afterEach(() => { chmodSync(dir, 0o755); rmSync(dir, { recursive: true, force: true }); });

describe("sync file port", () => {
  it("writes a secret with mode 0600 under a new directory, exact bytes, no temp file left", () => {
    createSyncFilePort().writeSecret(join(dir, "a", "k.json"), '{"x":1}');
    expect(readFileSync(join(dir, "a", "k.json"), "utf8")).toBe('{"x":1}');
    expect(statSync(join(dir, "a", "k.json")).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(dir, "a"))).toEqual(["k.json"]);
  });

  it("writes through a pid temp file into a new directory with the default mode", () => {
    const p = createSyncFilePort();
    const f = join(dir, "a", "b.json");
    expect(p.read(f)).toBeUndefined();
    p.writeViaPidTmp(f, "x");
    expect(p.read(f)).toBe("x");
    expect(statSync(f).mode & 0o777).toBe(0o666 & ~process.umask());
    expect(readdirSync(join(dir, "a"))).toEqual(["b.json"]);
  });

  it("replaceAtomic writes the exact text, creating the parent, and leaves no temp file", () => {
    createSyncFilePort().replaceAtomic(join(dir, "sub", "a.jsonl"), "x\n");
    expect(readFileSync(join(dir, "sub", "a.jsonl"), "utf8")).toBe("x\n");
    expect(readdirSync(join(dir, "sub"))).toEqual(["a.jsonl"]);
  });

  it("appendInDir creates the directory and adds the text verbatim", () => {
    const p = createSyncFilePort();
    const d = join(dir, "a", "b");
    const f = join(d, "x.jsonl");
    p.appendInDir(d, f, "one\n");
    p.appendInDir(d, f, "two\n");
    expect(readFileSync(f, "utf8")).toBe("one\ntwo\n");
    expect(p.stat(f)?.size).toBe(8);
  });

  it("reads a missing file as undefined but rethrows any other error", () => {
    const p = createSyncFilePort();
    writeFileSync(join(dir, "f"), "hi");
    expect(p.read(join(dir, "f"))).toBe("hi");
    expect(p.read(join(dir, "nope"))).toBeUndefined();
    mkdirSync(join(dir, "d"));
    expect(() => p.read(join(dir, "d"))).toThrow(/EISDIR/);
  });

  it("lists names (throwing on a missing directory) and reports exists, stat and lstat (undefined on error; lstat does not follow links)", () => {
    const p = createSyncFilePort();
    writeFileSync(join(dir, "f"), "abc");
    symlinkSync(join(dir, "f"), join(dir, "l"));
    expect(p.list(dir).sort()).toEqual(["f", "l"]);
    expect(() => p.list(join(dir, "nope"))).toThrow(/ENOENT/);
    expect(p.exists(join(dir, "f"))).toBe(true);
    expect(p.exists(join(dir, "nope"))).toBe(false);
    expect(p.stat(join(dir, "f"))?.size).toBe(3);
    expect(p.stat(join(dir, "f"))?.mtimeMs).toBeGreaterThan(0);
    expect(p.stat(join(dir, "nope"))).toBeUndefined();
    expect(p.stat(join(dir, "l"))?.size).toBe(3);
    expect(p.lstat(join(dir, "l"))?.size).not.toBe(3);
    expect(p.lstat(join(dir, "nope"))).toBeUndefined();
  });

  it("appendFsync adds the exact text with mode 0600 on creation and keeps what is there", () => {
    const p = createSyncFilePort();
    const f = join(dir, "f.jsonl");
    p.appendFsync(f, "a\n", 0o600);
    p.appendFsync(f, "b\n", 0o600);
    expect(readFileSync(f, "utf8")).toBe("a\nb\n");
    expect(statSync(f).mode & 0o777).toBe(0o600);
  });

  it("replaceFsync writes the exact text at mode 0600, even over a stale wide tmp, and leaves no tmp", () => {
    const p = createSyncFilePort();
    const f = join(dir, "f");
    writeFileSync(f, "old");
    writeFileSync(`${f}.tmp`, "stale");
    chmodSync(`${f}.tmp`, 0o644);
    p.replaceFsync(f, "new\n", 0o600);
    expect(readFileSync(f, "utf8")).toBe("new\n");
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["f"]);
  });

  it("chmod changes the mode and removeTree removes a tree, ignoring a missing one", () => {
    const p = createSyncFilePort();
    writeFileSync(join(dir, "f"), "x");
    p.chmod(join(dir, "f"), 0o600);
    expect(statSync(join(dir, "f")).mode & 0o777).toBe(0o600);
    mkdirSync(join(dir, "x", "y"), { recursive: true });
    p.removeTree(join(dir, "x"));
    p.removeTree(join(dir, "x"));
    expect(p.list(dir).sort()).toEqual(["f"]);
  });

  it("ensureDir, copy and remove work; remove of a missing file is quiet", () => {
    const p = createSyncFilePort();
    writeFileSync(join(dir, "a"), "x\n");
    p.ensureDir(join(dir, "bk", "deep"));
    p.copy(join(dir, "a"), join(dir, "bk", "deep", "b"));
    expect(p.read(join(dir, "bk", "deep", "b"))).toBe("x\n");
    p.remove(join(dir, "a"));
    p.remove(join(dir, "a"));
    expect(existsSync(join(dir, "a"))).toBe(false);
  });

  it("a listable dir is readable; a missing path, a plain file and a mode-000 dir are not", () => {
    const p = createSyncFilePort();
    mkdirSync(join(dir, "d"));
    writeFileSync(join(dir, "f"), "");
    expect(p.isReadableDir(join(dir, "d"))).toBe(true);
    expect(p.isReadableDir(join(dir, "none"))).toBe(false);
    expect(p.isReadableDir(join(dir, "f"))).toBe(false);
    chmodSync(join(dir, "d"), 0o000);
    expect(p.isReadableDir(join(dir, "d"))).toBe(false);
    chmodSync(join(dir, "d"), 0o755);
  });

  it("reports a change in a watched directory until closed", async () => {
    const p = createSyncFilePort();
    const seen: Array<string | null | undefined> = [];
    const close = p.watchDir(dir, (n) => seen.push(n));
    // fs.watch may report the name or, when the OS coalesces events under load, null; both are what sweep-progress reacts to.
    const hit = () => seen.some((n) => n === "w" || n === null || n === undefined);
    // A write made before the OS watcher is armed is lost (macOS FSEvents under a loaded full run), so keep writing until one is seen.
    const end = Date.now() + 10_000;
    for (let i = 0; !hit() && Date.now() < end; i++) {
      writeFileSync(join(dir, "w"), `x${i}`);
      await new Promise((r) => setTimeout(r, 50));
    }
    close();
    expect(hit()).toBe(true);
  });
});
