import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  abandonChild,
  createChildWorkspace,
  ensureFeatureWorkspace,
  makeTempRepo,
  repoOf,
  setGitCommand,
  type RepoInfo,
  type TempRepo,
  type Workspace,
} from "./index.js";

let t: TempRepo;
beforeEach(() => {
  t = makeTempRepo("demo");
});
afterEach(() => t.cleanup());

async function child(slug = "kid"): Promise<Workspace> {
  const repo = (await repoOf(t.dir)) as RepoInfo;
  const featureWs = await ensureFeatureWorkspace({ root: t.root, repo, featureSlug: "f1", baseDir: t.dir });
  return createChildWorkspace({ root: t.root, featureWs, featureSlug: "f1", childSlug: slug });
}

const sha = (rev: string) => t.git(["rev-parse", rev]);
const parents = (rev: string) => t.git(["log", "-1", "--format=%P", rev]).split(" ");
const show = (spec: string) => execFileSync("git", ["show", spec], { cwd: t.dir, encoding: "utf8" });
const copies = () => t.git(["for-each-ref", "--format=%(refname)", "refs/wolfpack/abandoned/"]).split("\n").filter(Boolean);
const indexOf = (ws: Workspace) => readFileSync(resolve(ws.path, t.git(["rev-parse", "--git-path", "index"], ws.path)));
const follow = (message: string) => execFileSync("sh", ["-c", /`([^`]*(?:git|mv) [^`]*)`/.exec(message)![1]!]);
const refusal = (ws: Workspace) =>
  abandonChild(ws).then(
    () => Promise.reject(new Error("not refused")),
    (e: Error) => e.message,
  );

describe("the copy an abandon keeps", () => {
  it("points at the tip of a clean child, and two children on one commit each get a ref", async () => {
    const [a, b] = [await child("a"), await child("b")];
    const tip = sha(a.branch);
    const first = await abandonChild(a);
    const second = await abandonChild(b);
    expect(first.ref).toMatch(new RegExp(`^refs/wolfpack/abandoned/${a.branch}/\\d+$`));
    expect([sha(first.ref!), sha(second.ref!)]).toEqual([tip, tip]);
    expect(copies()).toHaveLength(2);
    expect(first).toMatchObject({ unsaved: false, otherTip: false, staged: false });
  });

  it("keeps an edit of the same size made in the same second as the index was written", async () => {
    const ws = await child();
    t.git(["config", "core.trustctime", "false"]);
    const file = join(ws.path, "same.txt");
    writeFileSync(file, "aaaa");
    utimesSync(file, 1_000_000_000, 1_000_000_000);
    t.git(["add", "same.txt"], ws.path);
    utimesSync(resolve(ws.path, t.git(["rev-parse", "--git-path", "index"], ws.path)), 1_000_000_000.5, 1_000_000_000.5);
    writeFileSync(file, "bbbb");
    utimesSync(file, 1_000_000_000, 1_000_000_000);
    const { ref } = await abandonChild(ws);
    expect(show(`${ref}:same.txt`)).toBe("bbbb");
  });

  for (const [what, checkout] of [
    ["a detached HEAD", ["checkout", "-q", "--detach"]],
    ["another branch", ["checkout", "-q", "-b", "side"]],
  ] as const) {
    it(`reaches both tips with ${what} checked out`, async () => {
      const ws = await child();
      const tip = t.commitFile("branch.txt", "b", "on the branch", ws.path);
      t.git([...checkout], ws.path);
      t.git(["reset", "-q", "--hard", "HEAD~1"], ws.path);
      expect(sha(ws.branch)).toBe(tip);
      const head = t.commitFile("head.txt", "h", "on HEAD", ws.path);
      const res = await abandonChild(ws);
      expect(res).toMatchObject({ otherTip: true, unsaved: false });
      expect(parents(res.ref!)).toEqual([head, tip]);
      expect(show(`${res.ref}:head.txt`)).toBe("h");
    });
  }

  it("keeps both the staged version and the one on disk", async () => {
    const ws = await child();
    writeFileSync(join(ws.path, "a.txt"), "staged");
    t.git(["add", "a.txt"], ws.path);
    writeFileSync(join(ws.path, "a.txt"), "on disk");
    const res = await abandonChild(ws);
    expect(res).toMatchObject({ unsaved: true, staged: true });
    expect(show(`${res.ref}:a.txt`)).toBe("on disk");
    expect(show(`${parents(res.ref!).at(-1)}:a.txt`)).toBe("staged");
  });

  it("keeps the staged version of other files when some are conflicted", async () => {
    const ws = await child();
    t.commitFile("a.txt", "base", "base", ws.path);
    writeFileSync(join(ws.path, "a.txt"), "stashed");
    t.git(["stash", "-q"], ws.path);
    t.commitFile("a.txt", "committed", "committed", ws.path);
    expect(spawnSync("git", ["stash", "pop"], { cwd: ws.path }).status).not.toBe(0);
    writeFileSync(join(ws.path, "b.txt"), "v1");
    t.git(["add", "b.txt"], ws.path);
    writeFileSync(join(ws.path, "b.txt"), "v2");
    const onDisk = readFileSync(join(ws.path, "a.txt"), "utf8");
    const before = indexOf(ws);
    let after: Buffer | undefined;
    const res = await abandonChild(ws, async () => void (after = indexOf(ws)));
    expect(after).toEqual(before);
    expect(show(`${res.ref}:a.txt`)).toBe(onDisk);
    expect(show(`${res.ref}:b.txt`)).toBe("v2");
    expect(show(`${parents(res.ref!).at(-1)}:b.txt`)).toBe("v1");
  });

  it("deletes nothing when reading the branch tip is killed", async () => {
    const ws = await child();
    const fake = join(t.base, "git");
    writeFileSync(fake, '#!/bin/sh\ncase "$*" in "rev-parse -q --verify refs/heads/"*) kill -9 $$;; esac\nexec git "$@"\n');
    chmodSync(fake, 0o755);
    const prev = setGitCommand(fake);
    try {
      expect(await refusal(ws)).toMatch(/^nothing was deleted: /);
    } finally {
      setGitCommand(prev);
    }
    expect(existsSync(ws.path)).toBe(true);
    expect(t.git(["branch", "--list", ws.branch])).not.toBe("");
  });

  it("saves what exists when the branch is already deleted, and with an unborn HEAD", async () => {
    const gone = await child("gone");
    t.git(["update-ref", "-d", `refs/heads/${gone.branch}`]);
    writeFileSync(join(gone.path, "left.txt"), "left");
    expect(show(`${(await abandonChild(gone)).ref!}:left.txt`)).toBe("left");
    const unborn = await child("unborn");
    const tip = sha(unborn.branch);
    t.git(["checkout", "-q", "--orphan", "empty"], unborn.path);
    writeFileSync(join(unborn.path, "new.txt"), "new");
    const res = await abandonChild(unborn);
    expect(parents(res.ref!)[0]).toBe(tip);
    expect(show(`${res.ref}:new.txt`)).toBe("new");
  });

  it("drops copies older than 30 days, and keeps younger ones of the same branch", async () => {
    const ws = await child();
    const day = 24 * 60 * 60 * 1000;
    const [young, old] = [29, 31].map((d) => `refs/wolfpack/abandoned/${ws.branch}/${Date.now() - d * day}`);
    for (const ref of [young!, old!]) t.git(["update-ref", ref, "HEAD"]);
    const { ref } = await abandonChild(ws);
    expect(copies().sort()).toEqual([young, ref].sort());
  });

  it("names the copy when the delete fails after it was written", async () => {
    const ws = await child();
    t.git(["worktree", "lock", ws.path]);
    const message = await refusal(ws);
    expect(message).toContain(`(the copy is at ${copies()[0]})`);
    expect(existsSync(ws.path)).toBe(true);
  });
});

describe("a child whose folder is gone", () => {
  const listed = () => t.git(["worktree", "list", "--porcelain"]);

  it("is abandoned when the branch is gone too", async () => {
    const ws = await child();
    rmSync(ws.path, { recursive: true });
    t.git(["worktree", "prune"]);
    t.git(["branch", "-D", ws.branch]);
    const res = await abandonChild(ws);
    expect(res).toMatchObject({ gone: true });
    expect(res.ref).toBeUndefined();
  });

  for (const form of ["still listed", "no longer listed"]) {
    it(`keeps the branch's commits and removes only its own registration (${form} by git)`, async () => {
      const [ws, other] = [await child(), await child("other")];
      const tip = t.commitFile("c.txt", "c", "c", ws.path);
      rmSync(other.path, { recursive: true });
      rmSync(ws.path, { recursive: true });
      if (form === "no longer listed") {
        rmSync(resolve(t.dir, ".git", "worktrees", "feat-f1--kid"), { recursive: true });
        expect(listed()).not.toContain(ws.path);
        expect(spawnSync("git", ["worktree", "remove", "--force", ws.path], { cwd: t.dir, encoding: "utf8" }).stderr).toContain("is not a working tree");
      }
      const res = await abandonChild(ws);
      expect(sha(res.ref!)).toBe(tip);
      expect(listed()).not.toContain(ws.path);
      expect(listed()).toContain(other.path);
      expect(t.git(["branch", "--list", ws.branch])).toBe("");
    });
  }

  it("saves a detached HEAD that git still records", async () => {
    const ws = await child();
    const tip = sha(ws.branch);
    t.git(["checkout", "-q", "--detach"], ws.path);
    const head = t.commitFile("d.txt", "d", "detached", ws.path);
    rmSync(ws.path, { recursive: true });
    const res = await abandonChild(ws);
    expect(parents(res.ref!)).toEqual([head, tip]);
  });
});

describe("an abandon that cannot keep everything", () => {
  async function refusedUntil(ws: Workspace, said: string, fix: (message: string) => void = follow): Promise<void> {
    const before = indexOf(ws);
    const file = readFileSync(join(ws.path, "a.txt"), "utf8");
    const message = await refusal(ws);
    expect(message).toMatch(/^nothing was deleted: /);
    expect(message).toContain(said);
    expect(indexOf(ws)).toEqual(before);
    expect(readFileSync(join(ws.path, "a.txt"), "utf8")).toBe(file);
    expect(copies()).toEqual([]);
    fix(message);
    await abandonChild(ws);
    expect(existsSync(ws.path)).toBe(false);
  }

  async function conflicting(): Promise<Workspace> {
    t.commitFile("a.txt", "base", "base");
    const ws = await child();
    t.commitFile("a.txt", "theirs", "theirs");
    t.commitFile("a.txt", "ours", "ours", ws.path);
    return ws;
  }

  for (const op of ["merge", "cherry-pick", "revert", "am"]) {
    it(`refuses during a stopped ${op}, and stopping it as told keeps the files`, async () => {
      const ws = await conflicting();
      if (op === "revert") t.commitFile("a.txt", "again", "again", ws.path);
      const args = { merge: ["main"], "cherry-pick": ["main"], revert: ["--no-edit", "HEAD~1"], am: ["-3"] }[op]!;
      const input = execFileSync("git", ["format-patch", "-1", "--stdout", "main"], { cwd: t.dir });
      expect(spawnSync("git", [op, ...args], { cwd: ws.path, input }).status).not.toBe(0);
      const file = readFileSync(join(ws.path, "a.txt"), "utf8");
      await refusedUntil(ws, `git -C '${ws.path}' ${op} --quit`, (message) => {
        follow(message);
        expect(readFileSync(join(ws.path, "a.txt"), "utf8")).toBe(file);
      });
      expect(show(`${copies()[0]}:a.txt`)).toBe(file);
    });
  }

  it("keeps everything of a rebase stopped halfway, once stopped as told", async () => {
    const ws = await child();
    for (const [dir, text] of [
      [t.dir, "theirs"],
      [ws.path, "ours"],
    ] as const) {
      writeFileSync(join(dir, "x.txt"), text);
      writeFileSync(join(dir, "y.txt"), text);
      t.git(["add", "x.txt", "y.txt"], dir);
      t.git(["commit", "-qm", text], dir);
    }
    const tip = sha(ws.branch);
    expect(spawnSync("git", ["rebase", "main"], { cwd: ws.path }).status).not.toBe(0);
    writeFileSync(join(ws.path, "x.txt"), "resolved");
    t.git(["add", "x.txt"], ws.path);
    writeFileSync(join(ws.path, "y.txt"), "half done");
    writeFileSync(join(ws.path, "new.txt"), "untracked");
    const head = t.git(["rev-parse", "HEAD"], ws.path);
    const message = await refusal(ws);
    expect(message).toContain(`git -C '${ws.path}' rebase --quit`);
    follow(message);
    const { ref } = await abandonChild(ws);
    expect(["x.txt", "y.txt", "new.txt"].map((f) => show(`${ref}:${f}`))).toEqual(["resolved", "half done", "untracked"]);
    expect(parents(ref!).slice(0, 2)).toEqual([head, tip]);
    expect(show(`${parents(ref!)[2]}:x.txt`)).toBe("resolved");
  });

  for (const flag of ["assume-unchanged", "skip-worktree"]) {
    it(`refuses a ${flag} entry whose changes git would not see`, async () => {
      const ws = await child();
      t.commitFile("a.txt", "a", "a", ws.path);
      t.git(["update-index", `--${flag}`, "a.txt"], ws.path);
      writeFileSync(join(ws.path, "a.txt"), "changed");
      await refusedUntil(ws, `update-index --no-${flag} -- 'a.txt'`);
      expect(show(`${copies()[0]}:a.txt`)).toBe("changed");
    });
  }

  it("refuses a nested repository", async () => {
    const ws = await child();
    t.commitFile("a.txt", "a", "a", ws.path);
    const inner = join(ws.path, "in ner");
    mkdirSync(inner);
    t.git(["init", "-q"], inner);
    t.git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"], inner);
    await refusedUntil(ws, "in ner is a nested repository");
    expect(existsSync(`${ws.path}-in ner-saved`)).toBe(true);
  });

  it("refuses a filled submodule, and emptying it as told unblocks", async () => {
    const ws = await child();
    t.commitFile("a.txt", "a", "a", ws.path);
    const lib = join(t.base, "lib");
    mkdirSync(lib);
    t.git(["init", "-q"], lib);
    t.git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"], lib);
    t.git(["-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "sub"], ws.path);
    t.git(["commit", "-qm", "sub"], ws.path);
    await refusedUntil(ws, `git -C '${ws.path}' submodule deinit -f -- 'sub'`);
  });

  it("refuses when git cannot read a file", async () => {
    const ws = await child();
    t.commitFile("a.txt", "a", "a", ws.path);
    const locked = join(ws.path, "locked.txt");
    writeFileSync(locked, "x");
    chmodSync(locked, 0);
    await refusedUntil(ws, "fix what git reports there", () => chmodSync(locked, 0o600));
  });

  it("refuses a folder that is no longer a worktree, and moving it aside unblocks", async () => {
    const ws = await child();
    t.commitFile("a.txt", "a", "a", ws.path);
    rmSync(join(ws.path, ".git"));
    const message = await refusal(ws);
    expect(message).toContain("is no longer a git worktree");
    follow(message);
    await abandonChild(ws);
    expect(existsSync(`${ws.path}.leftover/a.txt`)).toBe(true);
  });
});
