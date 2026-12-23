// wolfpack-test: no-cache
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pruneCmd } from "./workspace-prune.js";

const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", a, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  }).trim();
/** A sub-agent child branch as wolfd names it: feat/<feature>--<name>-<8 hex>. */
const child = (n: string) => `feat/x--${n}-0badc0de`;

function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "prune-")));
  const main = path.join(root, "proj");
  execFileSync("git", ["init", "-q", "-b", "base", main]);
  git(main, "commit", "-q", "--allow-empty", "-m", "init");
  const wt = (branch: string) => {
    const p = path.join(root, "proj-wt", branch.replace("/", "-"));
    git(main, "worktree", "add", "-q", "-b", branch, p);
    return p;
  };
  return { root, main, wt };
}
const run = (root: string, o: { apply?: boolean; running?: string[] | null; yes?: boolean; confirm?: boolean } = {}) =>
  pruneCmd({
    root,
    apply: o.apply ?? false,
    yes: o.yes ?? true,
    running: o.running === undefined ? [] : o.running,
    confirm: async () => o.confirm ?? true,
    out: () => {},
  });
const byBranch = (rows: Array<{ branch: string; action: string; reason: string }>) =>
  Object.fromEntries(rows.map((r) => [r.branch, `${r.action}: ${r.reason}`]));

describe("workspace prune", () => {
  it("dry run lists merged clean child worktrees as removable and keeps dirty, unmerged, live and ignored-file ones with reasons", async () => {
    const f = fixture();
    fs.writeFileSync(path.join(f.main, ".git", "info", "exclude"), ".env\nnode_modules\n");
    const merged = f.wt(child("merged"));
    const dirty = f.wt(child("dirty"));
    fs.writeFileSync(path.join(dirty, "x"), "1");
    const ahead = f.wt(child("ahead"));
    git(ahead, "commit", "-q", "--allow-empty", "-m", "w");
    const live = f.wt(child("live"));
    const env = f.wt(child("env"));
    fs.writeFileSync(path.join(env, ".env"), "SECRET=1");
    const built = f.wt(child("built"));
    fs.mkdirSync(path.join(built, "node_modules"));
    fs.writeFileSync(path.join(built, "node_modules", "a"), "1");
    const rows = await run(f.root, { running: [live] });
    expect(byBranch(rows)).toEqual({
      [child("merged")]: "remove: merged into base",
      [child("dirty")]: "keep: uncommitted changes",
      [child("ahead")]: "keep: unmerged commits",
      [child("live")]: "keep: in use by a live thread or sub-agent",
      [child("env")]: "keep: ignored file .env",
      [child("built")]: "remove: merged into base",
    });
    expect(fs.existsSync(merged)).toBe(true);
  });

  it("keeps a fresh feature-thread worktree at the base tip: only sub-agent child worktrees are pruned", async () => {
    const f = fixture();
    f.wt("feat/abc1234-some-feature");
    f.wt("feat/home-thing");
    expect(byBranch(await run(f.root))).toEqual({
      "feat/abc1234-some-feature": "keep: not a sub-agent child worktree",
      "feat/home-thing": "keep: not a sub-agent child worktree",
    });
  });

  it("--apply removes only the removable child worktree and its branch, never the home checkout, and refuses without confirmation", async () => {
    const f = fixture();
    const merged = f.wt(child("merged"));
    const ahead = f.wt(child("ahead"));
    git(ahead, "commit", "-q", "--allow-empty", "-m", "w");
    await expect(run(f.root, { apply: true, yes: false, confirm: false })).rejects.toThrow(/not confirmed/);
    expect(fs.existsSync(merged)).toBe(true);
    await run(f.root, { apply: true, yes: false, confirm: true });
    expect(fs.existsSync(merged)).toBe(false);
    expect(git(f.main, "branch", "--list", child("merged"))).toBe("");
    expect(fs.existsSync(ahead)).toBe(true);
    expect(fs.existsSync(f.main)).toBe(true);
  });

  it("keeps every worktree when running threads are unknown, and a detached HEAD", async () => {
    const f = fixture();
    const w = f.wt(child("merged"));
    expect((await run(f.root, { running: null })).map((r) => r.action)).toEqual(["keep"]);
    git(w, "checkout", "-q", "--detach");
    expect(byBranch(await run(f.root))).toEqual({ "": "keep: detached HEAD" });
  });

  it("a gone upstream is not enough: removable only when the commits are on a remote branch", async () => {
    const f = fixture();
    const remote = path.join(f.root, "remote.git");
    execFileSync("git", ["init", "-q", "--bare", remote]);
    git(f.main, "remote", "add", "origin", remote);
    git(f.main, "push", "-q", "origin", "base");
    const kept = f.wt(child("lost"));
    git(kept, "commit", "-q", "--allow-empty", "-m", "unique");
    const safe = f.wt(child("safe"));
    git(safe, "commit", "-q", "--allow-empty", "-m", "pushed");
    git(kept, "push", "-q", "-u", "origin", child("lost"));
    git(safe, "push", "-q", "-u", "origin", child("safe"));
    git(safe, "push", "-q", "origin", `${child("safe")}:other`); // the same commits stay on origin/other
    git(f.main, "push", "-q", "origin", `:${child("lost")}`, `:${child("safe")}`);
    git(f.main, "fetch", "-q", "--prune");
    const by = byBranch(await run(f.root));
    expect(by[child("lost")]).toBe("keep: unmerged commits, upstream gone");
    expect(by[child("safe")]).toBe("remove: commits on a remote branch");
  });
});
