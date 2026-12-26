import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSyncFilePort } from "./sync-files.js";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hubd-syncfiles-"));
});
afterEach(() => {
  chmodSync(dir, 0o755);
  rmSync(dir, { recursive: true, force: true });
});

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

  it("reads bytes, classifies entries without following links (undefined only for a missing one) and resolves real paths", () => {
    const f = createSyncFilePort();
    writeFileSync(join(dir, "f"), Buffer.from([0, 255, 10]));
    mkdirSync(join(dir, "d"));
    symlinkSync(join(dir, "f"), join(dir, "l"));
    expect([...f.readBytes(join(dir, "f"))]).toEqual([0, 255, 10]);
    expect([f.kind(join(dir, "f")), f.kind(join(dir, "d")), f.kind(join(dir, "l")), f.kind(join(dir, "nope"))]).toEqual(["file", "dir", "symlink", undefined]);
    expect(f.realpath(join(dir, "l"))).toBe(f.realpath(join(dir, "f")));
    expect(() => f.realpath(join(dir, "nope"))).toThrow();
  });

  it("writeText, mkdir with mode, rename and link: exact bytes, requested dir mode, link never clobbers", () => {
    const f = createSyncFilePort();
    f.mkdir(join(dir, "a", "b"), { recursive: true, mode: 0o700 });
    f.writeText(join(dir, "a", "x"), "hi\n");
    f.rename(join(dir, "a", "x"), join(dir, "a", "y"));
    expect(readFileSync(join(dir, "a", "y"), "utf8")).toBe("hi\n");
    expect(existsSync(join(dir, "a", "x"))).toBe(false);
    expect(statSync(join(dir, "a", "b")).mode & 0o777).toBe(0o700);
    f.link(join(dir, "a", "y"), join(dir, "a", "z"));
    expect(readFileSync(join(dir, "a", "z"), "utf8")).toBe("hi\n");
    expect(() => f.link(join(dir, "a", "y"), join(dir, "a", "z"))).toThrow(/EEXIST/);
  });

  it("writeNew creates with the exact mode (despite umask) and refuses an existing file", () => {
    const f = createSyncFilePort();
    f.writeNew(join(dir, "n"), Buffer.from("abc"), 0o644);
    expect(readFileSync(join(dir, "n"), "utf8")).toBe("abc");
    expect(statSync(join(dir, "n")).mode & 0o777).toBe(0o644);
    expect(() => f.writeNew(join(dir, "n"), "x", 0o644)).toThrow(/EEXIST/);
    expect(readFileSync(join(dir, "n"), "utf8")).toBe("abc");
  });

  it("createFsynced writes the exact text with the mode on creation, and syncDir accepts a directory but throws on a missing one", () => {
    const f = createSyncFilePort();
    f.createFsynced(join(dir, "c"), "body\n", 0o600);
    expect(readFileSync(join(dir, "c"), "utf8")).toBe("body\n");
    expect(statSync(join(dir, "c")).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["c"]);
    f.syncDir(dir);
    expect(() => f.syncDir(join(dir, "nope"))).toThrow();
  });

  it("listDirs names only sub-directories, writeWithMode sets the mode on creation, statStrict reports file-ness and throws when missing", () => {
    const f = createSyncFilePort();
    mkdirSync(join(dir, "d"));
    writeFileSync(join(dir, "plain"), "x");
    expect(f.listDirs(dir)).toEqual(["d"]);
    f.writeWithMode(join(dir, "m"), "abc", 0o600);
    expect(readFileSync(join(dir, "m"), "utf8")).toBe("abc");
    expect(statSync(join(dir, "m")).mode & 0o777).toBe(0o600);
    expect([f.statStrict(join(dir, "m")).isFile, f.statStrict(join(dir, "m")).size, f.statStrict(dir).isFile]).toEqual([true, 3, false]);
    expect(() => f.statStrict(join(dir, "nope"))).toThrow(/ENOENT/);
  });

  it("listEntries gives each entry's own kind without following links, and lstatNs gives bigint ns stat or undefined when missing", () => {
    const f = createSyncFilePort();
    mkdirSync(join(dir, "d"));
    writeFileSync(join(dir, "plain"), "abc");
    symlinkSync(join(dir, "d"), join(dir, "ln"));
    expect(f.listEntries(dir).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: "d", kind: "dir" },
      { name: "ln", kind: "symlink" },
      { name: "plain", kind: "file" },
    ]);
    const st = f.lstatNs(join(dir, "plain"))!;
    expect([st.kind, st.size, typeof st.mtimeNs, typeof st.ctimeNs, typeof st.ino]).toEqual(["file", 3n, "bigint", "bigint", "bigint"]);
    expect(f.lstatNs(join(dir, "ln"))!.kind).toBe("symlink");
    expect(f.lstatNs(join(dir, "nope"))).toBeUndefined();
  });

  it("writeExclusive creates the file with the default mode and refuses an existing one", () => {
    const f = createSyncFilePort();
    f.writeExclusive(join(dir, "e"), "stub\n");
    expect(readFileSync(join(dir, "e"), "utf8")).toBe("stub\n");
    expect(() => f.writeExclusive(join(dir, "e"), "other")).toThrow(/EEXIST/);
    expect(readFileSync(join(dir, "e"), "utf8")).toBe("stub\n");
  });

  it("writeViaTmp creates the parent, writes the exact text through <path>.tmp and leaves no tmp", () => {
    const f = createSyncFilePort();
    f.writeViaTmp(join(dir, "p", "q", "f.json"), "{}\n");
    expect(readFileSync(join(dir, "p", "q", "f.json"), "utf8")).toBe("{}\n");
    expect(readdirSync(join(dir, "p", "q"))).toEqual(["f.json"]);
    mkdirSync(join(dir, "d"));
    expect(() => f.writeViaTmp(join(dir, "d"), "x")).toThrow(); // rename onto a directory fails
    expect(readFileSync(join(dir, "d.tmp"), "utf8")).toBe("x");
  });

  it("readBytesFrom returns the bytes from an offset and throws for a missing file", () => {
    const f = createSyncFilePort();
    writeFileSync(join(dir, "l"), "abcdef\n");
    expect(f.readBytesFrom(join(dir, "l"), 2, 3).toString()).toBe("cde");
    expect(() => f.readBytesFrom(join(dir, "nope"), 0, 1)).toThrow(/ENOENT/);
  });

  it("unlink removes the file and, unlike remove, throws when it is missing", () => {
    const f = createSyncFilePort();
    writeFileSync(join(dir, "u"), "x");
    f.unlink(join(dir, "u"));
    expect(existsSync(join(dir, "u"))).toBe(false);
    expect(() => f.unlink(join(dir, "u"))).toThrow(/ENOENT/);
  });

  it("isDirectory is true for a directory (and a link to one), false for a file or a missing path", () => {
    const f = createSyncFilePort();
    mkdirSync(join(dir, "d"));
    symlinkSync(join(dir, "d"), join(dir, "ln"));
    writeFileSync(join(dir, "plain"), "x");
    expect([f.isDirectory(join(dir, "d")), f.isDirectory(join(dir, "ln")), f.isDirectory(join(dir, "plain")), f.isDirectory(join(dir, "nope"))]).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});
