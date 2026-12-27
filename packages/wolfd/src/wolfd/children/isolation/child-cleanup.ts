/** Cleanup of a finished child's own worktree (work-wolfpack-JqkTCRM): removed only when it is safe, otherwise kept with a reason; recreated on resume. */
import { existsSync } from "node:fs";
import type { ChildRecord } from "../store/subagent-store.js";
import type { Workspace } from "@wolfpack/workspaces";
import { workspace } from "../../adapters/workspace.js";
import { unmergedCount } from "./child-git.js";
import type { ChildCtx } from "../child-ctx.js";
const { gitOk, uncleanReason } = workspace();

/** Run `fn` after every earlier worktree operation of this child (cleanup, recreate) has finished. */
export function withWorktreeLock<T>(ctx: ChildCtx, id: string, fn: () => Promise<T>): Promise<T> {
  const next = (ctx.worktreeOps.get(id) ?? Promise.resolve()).then(fn);
  const tail = next.then(
    () => undefined,
    () => undefined,
  );
  ctx.worktreeOps.set(id, tail);
  void tail.then(() => {
    if (ctx.worktreeOps.get(id) === tail) ctx.worktreeOps.delete(id);
  });
  return next;
}

/**
 * Why the child's worktree must be kept (uncommitted or ignored non-build files, another branch or a detached HEAD checked
 * out, commits outside `featureBranch` or the commit a home child was cut from, or a state git cannot read), or undefined
 * when removing it loses nothing.
 */
export async function inspectFinishedWorktree(rec: ChildRecord, featureBranch: string | undefined): Promise<string | undefined> {
  const ws = rec.workspace;
  if (!ws) return "it has no worktree";
  let status: string;
  let current: string;
  try {
    status = await gitOk(ws.path, ["status", "--porcelain", "--ignored"]);
    current = await gitOk(ws.path, ["branch", "--show-current"]);
  } catch {
    return "its worktree state could not be read";
  }
  const unclean = uncleanReason(status);
  if (unclean) return unclean;
  if (current !== ws.branch) return current === "" ? "HEAD is detached" : `${current} is checked out instead of ${ws.branch}`;
  const unmerged = await unmergedCount(rec, featureBranch);
  if (unmerged === undefined) return "its commits could not be compared with the parent branch";
  if (unmerged > 0) return `${unmerged} commit(s) not merged into the parent branch`;
  return undefined;
}

/**
 * Remove a worktree without force (git refuses one with changes; the caller has inspected it), then its branch. Throws only
 * when the worktree stays. Once it is gone a branch that cannot be deleted (checked out in another worktree) is returned as
 * a warning: the branch holds nothing unique, and a resume reuses it.
 */
export async function removeCleanWorktree(ws: Workspace): Promise<string | undefined> {
  await gitOk(ws.repo.mainDir, ["worktree", "remove", ws.path]);
  try {
    await gitOk(ws.repo.mainDir, ["branch", "-D", ws.branch]); // (inspected: no commit outside the parent branch)
    return undefined;
  } catch (e) {
    return `branch ${ws.branch} kept: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`;
  }
}

/**
 * Recreate the worktree `removeCleanWorktree` took away: same path and branch, cut from the parent tip (the feature
 * branch, or for a home child the commit it was cut from). An existing branch is reused only when it is an ancestor of that
 * tip; an existing path is an error. `rec.base` is left alone on purpose: unmergedCount counts a feature child against
 * the feature branch and a home child against `rec.base`, the very commit the recreated branch starts from, so both count 0
 * until the child commits.
 */
export async function recreateWorktree(rec: ChildRecord, featureBranch: string | undefined): Promise<Workspace | undefined> {
  const ws = rec.workspaceCleaned;
  if (!ws) return undefined;
  const from = featureBranch ?? rec.base;
  if (!from) throw new Error(`no parent branch or base commit is known to recreate ${ws.branch}`);
  if (existsSync(ws.path)) throw new Error(`${ws.path} already exists`);
  const main = ws.repo.mainDir;
  const branchExists = await gitOk(main, ["rev-parse", "--verify", "-q", `refs/heads/${ws.branch}`]).then(
    () => true,
    () => false,
  );
  if (branchExists) {
    const behind = await gitOk(main, ["merge-base", "--is-ancestor", ws.branch, from]).then(
      () => true,
      () => false,
    );
    if (!behind) throw new Error(`branch ${ws.branch} exists and is not an ancestor of ${from}`);
    // Move the reused branch up to the parent tip (it is an ancestor, so nothing is lost); git refuses when it is checked out elsewhere.
    await gitOk(main, ["branch", "-f", ws.branch, from]);
    await gitOk(main, ["worktree", "add", ws.path, ws.branch]);
  } else {
    await gitOk(main, ["worktree", "add", "-b", ws.branch, ws.path, from]);
  }
  delete rec.workspaceCleaned;
  rec.workspace = ws;
  return ws;
}
