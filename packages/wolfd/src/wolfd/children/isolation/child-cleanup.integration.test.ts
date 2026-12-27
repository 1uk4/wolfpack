import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Workspace } from "@wolfpack/workspaces";
import { inspectFinishedWorktree, recreateWorktree, removeCleanWorktree } from "./child-cleanup.js";
import type { ChildRecord } from "../store/subagent-store.js";

const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", a, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  }).trim();

function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "cleanup-")));
  const main = join(dir, "main");
  execFileSync("git", ["init", "-q", "-b", "feat/x", main]);
  git(main, "commit", "-q", "--allow-empty", "-m", "init");
  writeFileSync(join(main, ".git", "info", "exclude"), ".env\nnode_modules\n");
  const path = join(dir, "child");
  git(main, "worktree", "add", "-q", "-b", "child-b", path);
  const ws = { path, branch: "child-b", repo: { mainDir: main, toplevel: main } } as unknown as Workspace;
  const rec = { workspace: ws } as unknown as ChildRecord;
  return { rec, ws, path, main };
}

describe("inspectFinishedWorktree", () => {
  it("passes a clean worktree whose commits are all in the parent branch, even with disposable ignored build dirs", async () => {
    const s = setup();
    mkdirSync(join(s.path, "node_modules"));
    writeFileSync(join(s.path, "node_modules", "a"), "1");
    expect(await inspectFinishedWorktree(s.rec, "feat/x")).toBeUndefined();
  });

  it("names why a worktree is kept: uncommitted files, an ignored .env, unmerged commits, a detached HEAD", async () => {
    const dirty = setup();
    writeFileSync(join(dirty.path, "a.txt"), "x");
    expect(await inspectFinishedWorktree(dirty.rec, "feat/x")).toBe("uncommitted changes");
    const env = setup();
    writeFileSync(join(env.path, ".env"), "SECRET=1");
    expect(await inspectFinishedWorktree(env.rec, "feat/x")).toBe("ignored file .env");
    const ahead = setup();
    git(ahead.path, "commit", "-q", "--allow-empty", "-m", "work");
    expect(await inspectFinishedWorktree(ahead.rec, "feat/x")).toBe("1 commit(s) not merged into the parent branch");
    const detached = setup();
    git(detached.path, "checkout", "-q", "--detach");
    expect(await inspectFinishedWorktree(detached.rec, "feat/x")).toBe("HEAD is detached");
  });
});

describe("removeCleanWorktree", () => {
  it("returns a warning, not an error, when the worktree is gone but the branch is checked out in another worktree", async () => {
    const s = setup();
    git(s.main, "worktree", "add", "-q", "-f", join(s.main, "..", "second"), "child-b");
    expect(await removeCleanWorktree(s.ws)).toMatch(/^branch child-b kept: /);
    expect(existsSync(s.path)).toBe(false);
  });

  it("never forces: a worktree that gained a file is left in place", async () => {
    const s = setup();
    writeFileSync(join(s.path, "late.txt"), "x");
    await expect(removeCleanWorktree(s.ws)).rejects.toThrow();
    expect(existsSync(join(s.path, "late.txt"))).toBe(true);
  });
});

describe("recreateWorktree", () => {
  it("cuts a fresh branch from the parent tip, or reuses a branch that is an ancestor of it", async () => {
    const s = setup();
    await removeCleanWorktree(s.ws);
    const rec = { workspaceCleaned: s.ws, base: "unused" } as unknown as ChildRecord;
    git(s.main, "commit", "-q", "--allow-empty", "-m", "parent moved");
    expect((await recreateWorktree(rec, "feat/x"))?.path).toBe(s.path);
    expect(git(s.path, "rev-parse", "HEAD")).toBe(git(s.main, "rev-parse", "feat/x"));
    expect(rec.workspace).toBe(s.ws);
    expect(rec.workspaceCleaned).toBeUndefined();
    // the branch survives while only the folder is gone: it is reused, and moved up to the parent tip
    git(s.main, "worktree", "remove", s.path);
    git(s.main, "commit", "-q", "--allow-empty", "-m", "parent moved again");
    const again = { workspaceCleaned: s.ws } as unknown as ChildRecord;
    expect((await recreateWorktree(again, "feat/x"))?.branch).toBe("child-b");
    expect(git(s.path, "rev-parse", "HEAD")).toBe(git(s.main, "rev-parse", "feat/x"));
  });

  it("errors clearly on an existing path, or on an existing branch that is not an ancestor of the parent tip", async () => {
    const s = setup();
    const rec = { workspaceCleaned: s.ws } as unknown as ChildRecord;
    await expect(recreateWorktree(rec, "feat/x")).rejects.toThrow(/already exists/);
    git(s.path, "commit", "-q", "--allow-empty", "-m", "unique");
    git(s.main, "worktree", "remove", "--force", s.path);
    await expect(recreateWorktree(rec, "feat/x")).rejects.toThrow(/not an ancestor of feat\/x/);
    expect(rec.workspaceCleaned).toBe(s.ws);
  });
});
