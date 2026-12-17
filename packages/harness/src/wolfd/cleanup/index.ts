import { appendFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createExec, type Exec } from "../branches/git.js";
import type { BranchIndex, BranchNode, BranchKind } from "../branches/index.js";

export type CleanupAction = "remove-worktree+branch" | "remove-worktree" | "report-only";
export interface CleanupItem { path: string; branch?: string; kind: BranchKind; action: CleanupAction; reasons: string[] }
export interface CleanupPlan { token: string; items: CleanupItem[] }
export interface CleanupResult { path: string; branch?: string; ok: boolean; removedWorktree: boolean; removedBranch: boolean; reason?: string }

export interface CleanupOptions {
  exec?: Exec;
  now?: () => number;
  /** Plan token lifetime (default 60 s). */
  ttlMs?: number;
  /** Append each action as a line to this file (e.g. `<den>/cleanup.log`). */
  logFile?: string;
  log?: (line: string) => void;
}

interface Planned { at: number; root: string; heads: Map<string, string> }
const plans = new Map<string, Planned>();
const defaultExec = createExec(30_000).exec;

function flatten(n: BranchNode, out: BranchNode[] = []): BranchNode[] { out.push(n); for (const c of n.children) flatten(c, out); return out; }

async function head(exec: Exec, path: string): Promise<string | undefined> {
  const r = await exec(path, ["rev-parse", "HEAD"]);
  return r.code === 0 ? r.stdout.toString("utf8").trim() : undefined;
}

function logger(o: CleanupOptions, now: () => number) {
  return async (msg: string) => {
    const line = `${new Date(now()).toISOString()} ${msg}`;
    o.log?.(line);
    if (o.logFile) await appendFile(o.logFile, line + "\n").catch(() => {});
  };
}

/** Lists what a cleanup could remove. Only `safeToDelete` nodes are offered; everything else is report-only. */
export async function planCleanup(index: BranchIndex, root: string, o: CleanupOptions = {}): Promise<CleanupPlan> {
  const exec = o.exec ?? defaultExec, now = o.now ?? Date.now;
  const tree = await index.tree(root, { fresh: true });
  const items: CleanupItem[] = [];
  const heads = new Map<string, string>();
  for (const n of flatten(tree)) {
    if (n.kind === "workspace" || n.kind === "base") continue;
    const h = n.health;
    const removable = h.safeToDelete && !h.live && !h.dirty && !h.unknown && !n.pending;
    const sha = removable ? await head(exec, n.path) : undefined;
    if (removable && sha) {
      heads.set(n.path, sha);
      items.push({ path: n.path, branch: n.branch, kind: n.kind, action: n.branch ? "remove-worktree+branch" : "remove-worktree", reasons: h.reasons });
    } else if (h.stale || h.unmerged || h.dirty || h.unknown || h.orphan || h.live) {
      items.push({ path: n.path, branch: n.branch, kind: n.kind, action: "report-only", reasons: h.reasons });
    }
  }
  const token = randomUUID();
  plans.set(token, { at: now(), root, heads });
  return { token, items };
}

/** Removes the selected worktrees and branches when still safe. Never forces: plain worktree remove and `branch -d` only. */
export async function applyCleanup(index: BranchIndex, root: string, token: string, selectedPaths: string[], o: CleanupOptions = {}): Promise<CleanupResult[]> {
  const exec = o.exec ?? defaultExec, now = o.now ?? Date.now, ttl = o.ttlMs ?? 60_000;
  const log = logger(o, now);
  const plan = plans.get(token);
  plans.delete(token);
  const refuseAll = async (reason: string) => {
    const res = selectedPaths.map((path) => ({ path, ok: false, removedWorktree: false, removedBranch: false, reason }));
    for (const r of res) await log(`refuse ${r.path}: ${reason}`);
    return res;
  };
  if (!plan || plan.root !== root) return refuseAll("unknown or already used plan token");
  if (now() - plan.at > ttl) return refuseAll("plan token expired");

  const tree = await index.tree(root, { fresh: true });
  const nodes = new Map(flatten(tree).map((n) => [n.path, n]));
  const base = tree.children.find((c) => c.kind === "base") ?? tree;
  const results: CleanupResult[] = [];
  // Deepest paths first so sub-agent worktrees go before their parent.
  const ordered = [...selectedPaths].sort((a, b) => b.length - a.length);
  for (const path of ordered) {
    const node = nodes.get(path);
    const fail = async (reason: string, extra: Partial<CleanupResult> = {}) => {
      await log(`refuse ${path}: ${reason}`);
      results.push({ path, branch: node?.branch, ok: false, removedWorktree: false, removedBranch: false, reason, ...extra });
    };
    const planned = plan.heads.get(path);
    if (!node || !planned) { await fail("not part of the plan or no longer exists"); continue; }
    if (node.kind === "workspace" || node.kind === "base") { await fail("base and workspace are never removed"); continue; }
    const h = node.health;
    if (!h.safeToDelete || h.live || h.dirty || h.unknown || node.pending) { await fail(`no longer safe to delete: ${h.reasons.join("; ") || "state changed"}`); continue; }
    if ((await head(exec, path)) !== planned) { await fail("HEAD moved since the plan"); continue; }
    if (node.branch) {
      // `branch -d` would refuse after the worktree is gone; check first so nothing is removed half-way.
      const anc = await exec(base.path, ["merge-base", "--is-ancestor", node.branch, "HEAD"]);
      if (anc.code !== 0) { await fail("git does not consider the branch merged (squash or rebase); not force-deleting"); continue; }
    }
    const rm = await exec(base.path, ["worktree", "remove", path]);
    if (rm.code !== 0) { await fail(`git refused to remove the worktree: ${rm.stderr.trim().slice(0, 200)}`); continue; }
    await log(`removed worktree ${path}`);
    let removedBranch = false;
    if (node.branch) {
      const br = await exec(base.path, ["branch", "-d", node.branch]);
      if (br.code !== 0) { await fail(`worktree removed but git branch -d refused: ${br.stderr.trim().slice(0, 200)}`, { removedWorktree: true }); continue; }
      removedBranch = true;
      await log(`deleted branch ${node.branch}`);
    }
    results.push({ path, branch: node.branch, ok: true, removedWorktree: true, removedBranch });
  }
  await exec(base.path, ["worktree", "prune"]);
  await log("pruned worktrees");
  index.invalidate();
  return results;
}
