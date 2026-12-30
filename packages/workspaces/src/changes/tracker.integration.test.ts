import { existsSync, mkdirSync, symlinkSync, mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeTempRepo, type TempRepo } from "../temp-repo.js";
import { createChangeTracker } from "./index.js";

let root: string;
let den: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "chg-root-"));
  den = mkdtempSync(join(tmpdir(), "chg-den-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(den, { recursive: true, force: true });
});

const write = (rel: string, c: string) => {
  const p = join(root, rel);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, c);
  return p;
};

describe("change tracker", () => {
  it("classifies A/M/D with literal +/- counts from first-touch snapshots", async () => {
    write("mod.txt", "a\nb\nc\n");
    write("del.txt", "x\ny\n");
    const t = createChangeTracker({ denDir: den });
    const set = t.openSet({ threadId: "t1", root });
    const [mod, del, add] = ["mod.txt", "del.txt", "new.txt"].map((r) => join(root, r));
    for (const p of [mod, del, add]) await t.noteTouch(set.id, p);
    writeFileSync(mod, "a\nB\nc\nd\n");
    rmSync(del);
    writeFileSync(add, "1\n2\n3\n");
    await t.noteBash(set.id);
    expect(t.getSet(set.id)!.files).toEqual([
      { path: "del.txt", status: "D", added: 0, removed: 2, binary: false, source: "journal" },
      { path: "mod.txt", status: "M", added: 2, removed: 1, binary: false, source: "journal" },
      { path: "new.txt", status: "A", added: 3, removed: 0, binary: false, source: "journal" },
    ]);
    const diff = await t.getDiff(set.id, "mod.txt");
    expect(diff).toContain("+B");
    expect(diff).toContain("diff --git a/mod.txt b/mod.txt\n");
    expect(diff).toContain("+++ b/mod.txt\n");
    expect(diff).not.toContain(den);
  });

  it("keeps only the first pre-image of a file", async () => {
    const p = write("f.txt", "one\n");
    const t = createChangeTracker({ denDir: den });
    const set = t.openSet({ threadId: "t1", root });
    await t.noteTouch(set.id, p);
    writeFileSync(p, "two\n");
    await t.noteTouch(set.id, p);
    writeFileSync(p, "three\n");
    await t.noteBash(set.id);
    const pre = join(den, "changes", "t1", set.id, "pre", "f.txt");
    expect(readFileSync(pre, "utf8")).toBe("one\n");
    expect(t.getSet(set.id)!.files[0]).toMatchObject({ added: 1, removed: 1 });
  });

  it("ignores node_modules and records binary files without counts", async () => {
    const t = createChangeTracker({ denDir: den });
    const set = t.openSet({ threadId: "t1", root });
    const nm = write("node_modules/x/i.js", "1\n");
    await t.noteTouch(set.id, nm);
    const bin = join(root, "img.bin");
    await t.noteTouch(set.id, bin);
    writeFileSync(bin, Buffer.from([1, 0, 2]));
    await t.refresh(set.id, [nm, bin]);
    expect(t.getSet(set.id)!.files).toEqual([{ path: "img.bin", status: "A", added: 0, removed: 0, binary: true, source: "journal" }]);
  });

  it("closeThread removes the thread's snapshots", async () => {
    const p = write("f.txt", "one\n");
    const t = createChangeTracker({ denDir: den });
    const set = t.openSet({ threadId: "t1", root });
    await t.noteTouch(set.id, p);
    expect(existsSync(join(den, "changes", "t1"))).toBe(true);
    await t.closeThread("t1");
    expect(existsSync(join(den, "changes", "t1"))).toBe(false);
    expect(t.listSets("t1")).toEqual([]);
  });

  it("keeps a sub-agent set separate and the parent ignores the child root", async () => {
    const t = createChangeTracker({ denDir: den });
    const parent = t.openSet({ threadId: "t1", root });
    const childRoot = join(root, "wt", "sub");
    mkdirSync(childRoot, { recursive: true });
    const child = t.openSet({ threadId: "t2", root: childRoot, parentSetId: parent.id });
    const cf = join(childRoot, "c.txt");
    await t.noteTouch(child.id, cf);
    await t.noteTouch(parent.id, cf);
    writeFileSync(cf, "hi\n");
    await t.refresh(child.id, [cf]);
    await t.refresh(parent.id, [cf]);
    expect(t.getSet(child.id)!.parentSetId).toBe(parent.id);
    expect(t.getSet(child.id)!.files.map((f) => f.path)).toEqual(["c.txt"]);
    expect(t.getSet(parent.id)!.files).toEqual([]);
  });
});

describe("change tracker without a base ref", () => {
  let repo: TempRepo;
  afterEach(() => repo?.cleanup());
  it("takes pre-images from HEAD in a repo when the first action is bash, keeping deleted files", async () => {
    repo = makeTempRepo();
    repo.commitFile("mod.txt", "1\n2\n");
    repo.commitFile("del.txt", "x\n");
    const t = createChangeTracker({ denDir: den });
    const set = t.openSet({ threadId: "ada/home", root: repo.dir });
    writeFileSync(join(repo.dir, "mod.txt"), "1\n2\n3\n");
    rmSync(join(repo.dir, "del.txt"));
    writeFileSync(join(repo.dir, "new.txt"), "n\n");
    await t.noteBash(set.id);
    expect(t.getSet(set.id)!.files).toEqual([
      { path: "del.txt", status: "D", added: 0, removed: 1, binary: false, source: "git" },
      { path: "mod.txt", status: "M", added: 1, removed: 0, binary: false, source: "git" },
      { path: "new.txt", status: "A", added: 1, removed: 0, binary: false, source: "git" },
    ]);
  });

  it("reports M with no diff for an unsnapshotted file in a non-git root", async () => {
    const p = write("f.txt", "a\n");
    const t = createChangeTracker({ denDir: den });
    const set = t.openSet({ threadId: "t1", root });
    await t.refresh(set.id, [p]);
    expect(t.getSet(set.id)!.files).toEqual([{ path: "f.txt", status: "M", added: 0, removed: 0, binary: false, source: "watcher" }]);
  });
});

describe("change tracker with a git base", () => {
  let repo: TempRepo;
  afterEach(() => repo?.cleanup());
  it("takes the pre-image lazily from the base ref for files the tracker never saw first", async () => {
    repo = makeTempRepo();
    repo.commitFile("a.txt", "1\n2\n");
    const t = createChangeTracker({ denDir: den });
    const set = t.openSet({ threadId: "t1", root: repo.dir, baseRef: "HEAD" });
    writeFileSync(join(repo.dir, "a.txt"), "1\n2\n3\n");
    writeFileSync(join(repo.dir, "n.txt"), "z\n");
    await t.noteBash(set.id);
    expect(t.getSet(set.id)!.files).toEqual([
      { path: "a.txt", status: "M", added: 1, removed: 0, binary: false, source: "git" },
      { path: "n.txt", status: "A", added: 1, removed: 0, binary: false, source: "git" },
    ]);
  });

  it("drops git-sourced files when the base ref moves forward, keeping journal pre-images", async () => {
    repo = makeTempRepo();
    for (let i = 0; i < 10; i++) repo.commitFile(`f${i}.txt`, "old\n");
    repo.commitFile("j.txt", "j1\n");
    repo.git(["branch", "oldbase"]);
    for (let i = 0; i < 10; i++) repo.commitFile(`f${i}.txt`, "new\n");
    const t = createChangeTracker({ denDir: den });
    const set = t.openSet({ threadId: "t1", root: repo.dir, baseRef: "oldbase" });
    await t.noteTouch(set.id, join(repo.dir, "j.txt"));
    writeFileSync(join(repo.dir, "j.txt"), "j1\nj2\n");
    await t.noteBash(set.id);
    expect(t.getSet(set.id)!.files).toHaveLength(11);
    repo.git(["branch", "-f", "oldbase", "HEAD"]);
    writeFileSync(join(repo.dir, "f0.txt"), "new\nmore\n");
    await t.noteBash(set.id);
    expect(t.getSet(set.id)!.files).toEqual([
      { path: "f0.txt", status: "M", added: 1, removed: 0, binary: false, source: "git" },
      { path: "j.txt", status: "M", added: 1, removed: 0, binary: false, source: "journal" },
    ]);
  });
});

describe("change tracker base move racing a refresh", () => {
  let repo: TempRepo;
  afterEach(() => repo?.cleanup());
  it("does not keep a pre-image from the old base when a refresh is in flight as the base moves", async () => {
    repo = makeTempRepo();
    for (let i = 0; i < 3; i++) repo.commitFile(`f${i}.txt`, "old\n");
    repo.git(["branch", "oldbase"]);
    for (let i = 0; i < 3; i++) repo.commitFile(`f${i}.txt`, "new\n");
    const t = createChangeTracker({ denDir: den });
    const set = t.openSet({ threadId: "t1", root: repo.dir, baseRef: "oldbase" });
    await t.noteBash(set.id);
    repo.git(["branch", "-f", "oldbase", "HEAD"]);
    writeFileSync(join(repo.dir, "f0.txt"), "new\nmore\n");
    const inflight = t.refresh(set.id, ["f1.txt", "f2.txt"]);
    await Promise.all([inflight, t.noteBash(set.id)]);
    expect(t.getSet(set.id)!.files).toEqual([{ path: "f0.txt", status: "M", added: 1, removed: 0, binary: false, source: "git" }]);
  });
});

describe("change tracker edge cases", () => {
  let repo: TempRepo;
  afterEach(() => repo?.cleanup());

  it("keeps the first HEAD as the base when a commit lands during the thread", async () => {
    repo = makeTempRepo();
    repo.commitFile("a.txt", "1\n");
    const t = createChangeTracker({ denDir: den });
    const set = t.openSet({ threadId: "t1", root: repo.dir });
    writeFileSync(join(repo.dir, "a.txt"), "1\n2\n");
    await t.noteBash(set.id);
    repo.git(["commit", "-qam", "agent commit"]);
    await t.noteBash(set.id);
    expect(t.getSet(set.id)!.files).toEqual([{ path: "a.txt", status: "M", added: 1, removed: 0, binary: false, source: "git" }]);
  });

  it("matches non-ASCII file names against the base", async () => {
    repo = makeTempRepo();
    repo.commitFile("café.txt", "1\n");
    const t = createChangeTracker({ denDir: den });
    const set = t.openSet({ threadId: "t1", root: repo.dir, baseRef: "HEAD" });
    writeFileSync(join(repo.dir, "café.txt"), "1\n2\n");
    await t.noteBash(set.id);
    expect(t.getSet(set.id)!.files).toEqual([{ path: "café.txt", status: "M", added: 1, removed: 0, binary: false, source: "git" }]);
    expect((await t.baseDiff(set.id)).files.map((f) => f.path)).toEqual([]); // already tracked
  });

  it("does not follow a symlinked directory out of the root", async () => {
    const outside = mkdtempSync(join(tmpdir(), "chg-out-"));
    try {
      writeFileSync(join(outside, "x.txt"), "secret\n");
      symlinkSync(outside, join(root, "link"));
      const t = createChangeTracker({ denDir: den });
      const set = t.openSet({ threadId: "t1", root });
      await t.noteTouch(set.id, join(root, "link", "x.txt"));
      await t.refresh(set.id, [join(root, "link", "x.txt")]);
      expect(t.getSet(set.id)!.files).toEqual([]);
      expect(existsSync(join(den, "changes", "t1", set.id, "pre", "link"))).toBe(false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("never copies or lists what is under an unread folder, however it is reached", async () => {
    const repo = makeTempRepo();
    const alias = join(root, "alias");
    symlinkSync(repo.dir, alias);
    mkdirSync(join(repo.dir, "den", "connections"), { recursive: true });
    const key = join(repo.dir, "den", "connections", "a.json");
    writeFileSync(key, "fake-key-old\n");
    writeFileSync(join(repo.dir, "kept.txt"), "one\n");
    repo.git(["add", "-A"]);
    repo.git(["commit", "-qm", "base"]);
    symlinkSync(join("den", "connections"), join(repo.dir, "dirlink"));
    const inner = join(alias, "den");
    const events: string[] = [];
    const t = createChangeTracker({ denDir: inner, unread: [join(inner, "connections")], emit: (e) => events.push(...e.paths) });
    const set = t.openSet({ threadId: "t1", root: repo.dir, baseRef: "HEAD" });
    const added = join(repo.dir, "den", "connections", "b.json");
    const tokens = join(repo.dir, "den", "connections", "tokens");
    mkdirSync(tokens);
    const signIn = [join(tokens, "a.json"), join(tokens, "a.lock")];
    for (const p of signIn) writeFileSync(p, "fake-token\n");
    for (const p of [key, added, ...signIn, join(repo.dir, "dirlink", "a.json"), join(repo.dir, "kept.txt")]) await t.noteTouch(set.id, p);
    writeFileSync(key, "fake-key-new\n");
    writeFileSync(added, "fake-key-added\n");
    writeFileSync(join(repo.dir, "kept.txt"), "two\n");
    symlinkSync(join("den", "connections", "a.json"), join(repo.dir, "filelink"));
    await t.noteBash(set.id);
    const copies = readdirSync(join(inner, "changes"), { recursive: true }).map(String);
    expect(copies.filter((p) => p.endsWith(".json") || p.endsWith(".lock"))).toEqual([]);
    expect(t.getSet(set.id)!.files.map((f) => f.path)).not.toContainEqual(expect.stringContaining("connections"));
    expect(t.getSet(set.id)!.files.map((f) => f.path)).toContain("kept.txt");
    expect(events.filter((p) => p.includes("connections"))).toEqual([]);
    const listed = (await t.baseDiff(set.id)).files.map((f) => f.path);
    expect(listed.filter((p) => p.includes("connections") || p === "filelink")).toEqual([]);
    expect(await t.getDiff(set.id, "den/connections/a.json")).toBe("");
    repo.cleanup();
  });
});
