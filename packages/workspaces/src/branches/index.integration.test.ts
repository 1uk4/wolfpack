import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeTempRepo, type TempRepo } from "../temp-repo.js";
import { createBranchIndex, type BranchNode, type Exec, type Owner } from "./index.js";
import { defaultExec } from "./git.js";

let repo: TempRepo;
beforeEach(() => {
  repo = makeTempRepo("demo");
});
afterEach(() => repo.cleanup());

const find = (n: BranchNode, branch: string): BranchNode | undefined => (n.branch === branch ? n : n.children.map((c) => find(c, branch)).find(Boolean));
const wt = (branch: string) => {
  const p = join(repo.root, branch.replace("/", "-"));
  repo.git(["worktree", "add", "-q", "-b", branch, p]);
  return p;
};
const counting = () => {
  const calls: { cwd: string; args: string[] }[] = [];
  const exec: Exec = (cwd, args, input) => {
    calls.push({ cwd, args });
    return defaultExec(cwd, args, input);
  };
  return { calls, exec };
};
const updated = (idx: ReturnType<typeof createBranchIndex>) =>
  new Promise<void>((r) => {
    const off = idx.on("update", () => {
      off();
      r();
    });
  });

describe("branch index stats", () => {
  it("counts files, lines and test lines from git, skipping ignored node_modules, and reuses the blob cache", async () => {
    repo.commitFile("src/a.ts", "a\nb\nc\n");
    repo.commitFile("src/a.test.ts", "x\ny\n");
    repo.commitFile(".gitignore", "node_modules/\n");
    mkdirSync(join(repo.dir, "node_modules/pkg"), { recursive: true });
    writeFileSync(join(repo.dir, "node_modules/pkg/i.js"), "1\n2\n3\n4\n5\n");
    const { calls, exec } = counting();
    const idx = createBranchIndex({ owners: () => [], exec });
    const base = (await idx.tree(repo.dir, { fresh: true })).children[0];
    expect(base.stats).toMatchObject({ files: 4, lines: 7, testLines: 2 });
    expect(base.stats.lastChange).toBe(Number(repo.git(["log", "-1", "--format=%ct"])) * 1000);
    calls.length = 0;
    await idx.tree(repo.dir, { fresh: true });
    expect(calls.filter((c) => c.args[0] === "cat-file")).toEqual([]);
    idx.close();
  });

  it("serves a second tree() without spawning git, and a commit invalidates it", async () => {
    const { calls, exec } = counting();
    const idx = createBranchIndex({ owners: () => [], exec });
    await idx.tree(repo.dir);
    calls.length = 0;
    await idx.tree(repo.dir);
    expect(calls).toEqual([]);
    const done = updated(idx);
    repo.commitFile("b.txt", "1\n2\n");
    await idx.tree(repo.dir);
    await done;
    expect((await idx.tree(repo.dir)).children[0].stats).toMatchObject({ files: 2, lines: 3 });
    idx.close();
  });

  it("refreshes only the worktree a tracker event names", async () => {
    const a = wt("feat/a");
    wt("feat/b");
    let fire: (e: { setId: string; paths: string[]; version: number }) => void = () => {};
    const tracker = {
      on: (_: "change", fn: typeof fire) => {
        fire = fn;
        return () => {};
      },
      getSet: () => ({ root: a }),
    };
    const { calls, exec } = counting();
    const idx = createBranchIndex({ owners: () => [], exec, tracker, debounceMs: 5 });
    await idx.tree(repo.dir, { fresh: true });
    calls.length = 0;
    writeFileSync(join(a, "new.txt"), "1\n");
    const done = updated(idx);
    fire({ setId: "s", paths: ["new.txt"], version: 1 });
    await done;
    expect([...new Set(calls.filter((c) => c.args[0] === "status").map((c) => c.cwd))]).toEqual([a]);
    expect(find(await idx.tree(repo.dir), "feat/a")!.health.dirty).toBe(true);
    idx.close();
  });
});

describe("branch index health", () => {
  /** Worktrees shared by the health tests: one per landing style plus dirty, live and a sub-agent. */
  async function landed() {
    repo.commitFile("c.txt", "one\n");
    const merge = wt("feat/merge"),
      pick = wt("feat/pick"),
      sq = wt("feat/squash"),
      sq2 = wt("feat/squash2"),
      dirty = wt("feat/dirty"),
      live = wt("feat/live"),
      child = wt("feat/live--kid");
    repo.commitFile("m.txt", "m\n", "m", merge);
    repo.commitFile("p.txt", "p\n", "p", pick);
    repo.commitFile("s.txt", "s\n", "s", sq);
    repo.commitFile("c.txt", "two\n", "c2", sq2);
    repo.commitFile("c.txt", "two\ntwo-b\n", "c3", sq2); // two commits: the squash patch matches neither, so cherry cannot prove it merged
    repo.commitFile("l.txt", "l\n", "l", live);
    repo.commitFile("k.txt", "k\n", "k", child);
    writeFileSync(join(dirty, "wip.txt"), "wip\n");
    repo.git(["merge", "--no-ff", "-q", "-m", "merge m", "feat/merge"]);
    repo.git(["cherry-pick", repo.git(["rev-parse", "feat/pick"], pick)]);
    repo.git(["merge", "--squash", "feat/squash"]);
    repo.git(["commit", "-q", "-m", "squash s"]);
    repo.git(["merge", "--squash", "feat/squash2"]);
    repo.git(["commit", "-q", "-m", "squash c"]);
    repo.commitFile("c.txt", "three\n", "base edits c");
    const owners: Owner[] = [
      { path: live, threadId: "t-live", kind: "thread", live: true },
      { path: child, threadId: "t-kid", kind: "subagent", subagentId: "kid", live: true },
      { path: sq2, threadId: "t-sq2", kind: "thread", live: false },
      { path: merge, threadId: "t-merge", kind: "thread", live: false },
      { path: dirty, threadId: "t-dirty", kind: "thread", live: false },
    ];
    const idx = createBranchIndex({ owners: () => owners, now: () => Date.now() + 30 * 86_400_000 });
    return { idx, tree: await idx.tree(repo.dir, { fresh: true }), live };
  }

  it("tells merged from unmerged for merge, cherry-pick and squash landings", async () => {
    const { idx, tree } = await landed();
    const h = (b: string) => find(tree, b)!.health;
    expect(h("feat/merge").unmerged).toBe(false);
    expect(h("feat/pick").unmerged).toBe(false);
    expect(h("feat/squash").unmerged).toBe(false);
    expect(h("feat/squash2").unmerged).toBe(true);
    idx.close();
  });

  it("flags dirty, orphan and stale, and keeps a live or dirty worktree out of stale", async () => {
    const { idx, tree } = await landed();
    const h = (b: string) => find(tree, b)!.health;
    expect(h("feat/dirty")).toMatchObject({ dirty: true, stale: false });
    expect(h("feat/live")).toMatchObject({ stale: false, orphan: false, unmerged: true });
    expect(h("feat/squash2")).toMatchObject({ stale: true, orphan: false });
    expect(h("feat/pick").orphan).toBe(true);
    idx.close();
  });

  it("marks safeToDelete only for a clean, merged worktree nobody is live in", async () => {
    const { idx, tree } = await landed();
    const safe = (b: string) => find(tree, b)!.health.safeToDelete;
    expect(safe("feat/merge")).toBe(true);
    expect(safe("feat/squash2")).toBe(false); // unmerged
    expect(safe("feat/dirty")).toBe(false);
    expect(safe("feat/live")).toBe(false); // live and unmerged
    expect(find(tree, "feat/merge")!.health.reasons.join(" ")).toContain("safe to delete");
    idx.close();
  });

  it("nests a sub-agent worktree under its thread and reports the delta against the parent", async () => {
    const { idx, tree } = await landed();
    expect(find(tree, "feat/live")!.children.map((c) => [c.kind, c.branch, c.subagentId])).toEqual([["subagent", "feat/live--kid", "kid"]]);
    expect(find(tree, "feat/live")!.stats.delta).toEqual({ files: 1, added: 1, removed: 0 });
    expect(tree.children[0].kind).toBe("base");
    idx.close();
  });

  it("does not call a fresh worktree on an old base stale", async () => {
    delete process.env.GIT_COMMITTER_DATE;
    repo.cleanup();
    process.env.GIT_COMMITTER_DATE = "2020-01-01T00:00:00Z";
    repo = makeTempRepo("demo");
    delete process.env.GIT_COMMITTER_DATE;
    wt("feat/fresh");
    const idx = createBranchIndex({ owners: () => [] });
    const n = find(await idx.tree(repo.dir, { fresh: true }), "feat/fresh")!;
    expect(n.health.stale).toBe(false);
    expect(n.health.unknown).toBe(false);
    idx.close();
  });

  it("ignores an invalidate for a path that is no worktree: no respawn on the next tree()", async () => {
    const { calls, exec } = counting();
    const idx = createBranchIndex({ owners: () => [], exec });
    await idx.tree(repo.dir, { fresh: true });
    idx.invalidate("/no/such/worktree");
    await new Promise((r) => setTimeout(r, 30));
    calls.length = 0;
    await idx.tree(repo.dir);
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toEqual([]);
    idx.close();
  });

  it("re-reads the status of a dirty worktree after the TTL, so edits made outside the tracker show up", async () => {
    const a = wt("feat/a");
    writeFileSync(join(a, "wip.txt"), "1\n");
    let t = Date.now();
    const idx = createBranchIndex({ owners: () => [], now: () => t, statusTtlMs: 30_000 });
    const lines = async () => find(await idx.tree(repo.dir), "feat/a")!.stats.lines;
    const base = await lines();
    writeFileSync(join(a, "wip.txt"), "1\n2\n3\n");
    await lines();
    expect(await lines()).toBe(base); // inside the TTL: served from cache
    t += 31_000;
    const done = updated(idx);
    await lines();
    await done;
    expect(await lines()).toBe(base + 2);
    idx.close();
  });
});

describe("branch index merged detection", () => {
  it("does not call a branch merged when base cherry-picked its only commit and then reverted it", async () => {
    const rev = wt("feat/rev");
    repo.commitFile("r.txt", "r\n", "r", rev);
    repo.commitFile("other.txt", "o\n", "base moves on"); // a different parent, so the pick is a new commit, not the same sha
    repo.git(["cherry-pick", repo.git(["rev-parse", "feat/rev"], rev)]);
    repo.git(["revert", "--no-edit", "HEAD"]);
    const idx = createBranchIndex({ owners: () => [] });
    expect(find(await idx.tree(repo.dir, { fresh: true }), "feat/rev")!.health.unmerged).toBe(true);
    idx.close();
  });

  it("does not call a branch merged when its only unmerged content sits in a merge commit", async () => {
    const mc = wt("feat/mc"),
      side = wt("feat/side");
    repo.commitFile("p.txt", "p\n", "p", mc);
    repo.commitFile("s.txt", "s\n", "s", side);
    repo.git(["merge", "--no-ff", "--no-commit", "-q", "feat/side"], mc);
    writeFileSync(join(mc, "evil.txt"), "only in the merge\n");
    repo.git(["add", "evil.txt"], mc);
    repo.git(["commit", "-q", "-m", "merge side with extra"], mc);
    repo.git(["cherry-pick", repo.git(["rev-parse", "feat/mc~1"], mc)]);
    repo.git(["cherry-pick", repo.git(["rev-parse", "feat/side"], mc)]);
    const idx = createBranchIndex({ owners: () => [] });
    expect(find(await idx.tree(repo.dir, { fresh: true }), "feat/mc")!.health.unmerged).toBe(true);
    idx.close();
  });
});

describe("branch index safe-to-delete guards", () => {
  const HOUR2 = 2 * 3_600_000;
  it("withholds safeToDelete once the status is older than the TTL, and drops it when an untracked edit dirties the worktree", async () => {
    const a = wt("feat/a");
    let t = Date.now() + HOUR2;
    const idx = createBranchIndex({ owners: () => [], now: () => t, statusTtlMs: 30_000 });
    expect(find(await idx.tree(repo.dir, { fresh: true }), "feat/a")!.health.safeToDelete).toBe(true);
    writeFileSync(join(a, "secret.txt"), "x\n"); // no tracker event
    t += 31_000;
    const done = updated(idx);
    const served = find(await idx.tree(repo.dir), "feat/a")!.health;
    expect(served.safeToDelete).toBe(false);
    expect(served.reasons).toContain("status stale");
    await done;
    const after = find(await idx.tree(repo.dir), "feat/a")!.health;
    expect(after).toMatchObject({ dirty: true, safeToDelete: false });
    idx.close();
  });

  it("does not call a brand-new worktree safe to delete until the grace period has passed", async () => {
    wt("feat/new");
    const idx = createBranchIndex({ owners: () => [] });
    expect(find(await idx.tree(repo.dir, { fresh: true }), "feat/new")!.health.safeToDelete).toBe(false);
    idx.close();
    const idx0 = createBranchIndex({ owners: () => [], graceMs: 0 });
    expect(find(await idx0.tree(repo.dir, { fresh: true }), "feat/new")!.health.safeToDelete).toBe(true);
    idx0.close();
  });

  it("blocks safeToDelete on ignored files outside the default build list, but not on node_modules", async () => {
    repo.commitFile(".gitignore", ".env\nnode_modules/\n");
    const env = wt("feat/env"),
      nm = wt("feat/nm");
    writeFileSync(join(env, ".env"), "KEY=1\n");
    mkdirSync(join(nm, "node_modules/p"), { recursive: true });
    writeFileSync(join(nm, "node_modules/p/i.js"), "1\n");
    const idx = createBranchIndex({ owners: () => [], now: () => Date.now() + HOUR2 });
    const tree = await idx.tree(repo.dir, { fresh: true });
    expect(find(tree, "feat/env")!.health.safeToDelete).toBe(false);
    expect(find(tree, "feat/env")!.health.reasons).toContain("ignored files present");
    expect(find(tree, "feat/nm")!.health.safeToDelete).toBe(true);
    idx.close();
  });
});

describe("branch index refresh races and links", () => {
  it("fresh:true started while a non-forced refresh runs reflects a change made after that refresh began", async () => {
    let armed = false,
      hit = false;
    const exec: Exec = async (cwd, args, input) => {
      const r = await defaultExec(cwd, args, input);
      if (armed && !hit && args[0] === "status") {
        hit = true;
        writeFileSync(join(repo.dir, "late.txt"), "1\n");
      }
      return r;
    };
    const idx = createBranchIndex({ owners: () => [], exec });
    await idx.tree(repo.dir, { fresh: true });
    repo.commitFile("b.txt", "b\n"); // moves git: the next tree() starts a background refresh
    armed = true;
    await idx.tree(repo.dir);
    const fresh = await idx.tree(repo.dir, { fresh: true });
    expect(fresh.children[0].health.dirty).toBe(true);
    idx.close();
  });

  it("does not count an untracked symlink to a file outside the worktree", async () => {
    const out = mkdtempSync(join(tmpdir(), "outside-"));
    try {
      writeFileSync(join(out, "big.txt"), "x\n".repeat(100));
      const idx = createBranchIndex({ owners: () => [] });
      const before = (await idx.tree(repo.dir, { fresh: true })).children[0].stats;
      symlinkSync(join(out, "big.txt"), join(repo.dir, "link.txt"));
      const after = (await idx.tree(repo.dir, { fresh: true })).children[0].stats;
      expect(after.files).toBe(before.files);
      expect(after.lines).toBe(before.lines);
      idx.close();
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
