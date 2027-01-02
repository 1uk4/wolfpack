import { appendFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { createExec, type Exec } from "../branches/git.js";
import type { BranchIndex, BranchNode, BranchKind } from "../branches/index.js";

export type CleanupAction = "remove-worktree+branch" | "remove-worktree" | "report-only";
export interface CleanupItem {
  path: string;
  branch?: string;
  kind: BranchKind;
  action: CleanupAction;
  reasons: string[];
}
export interface CleanupPlan {
  token: string;
  items: CleanupItem[];
}
/** `partial` means the worktree is gone but the branch was kept. */
export interface CleanupResult {
  path: string;
  branch?: string;
  ok: boolean;
  outcome: "removed" | "partial" | "refused";
  removedWorktree: boolean;
  removedBranch: boolean;
  reason?: string;
}

export interface CleanupOptions {
  exec?: Exec;
  now?: () => number;
  /** Plan token lifetime (default 60 s). */
  ttlMs?: number;
  /** Append each action as a line to this file (e.g. `<den>/cleanup.log`). */
  logFile?: string;
  log?: (line: string) => void;
}

interface Planned {
  at: number;
  root: string;
  heads: Map<string, string>;
}
const plans = new Map<string, Planned>();
const defaultExec = createExec(30_000).exec;

function flatten(n: BranchNode, out: BranchNode[] = []): BranchNode[] {
  out.push(n);
  for (const c of n.children) flatten(c, out);
  return out;
}

async function head(exec: Exec, path: string): Promise<string | undefined> {
  const r = await exec(path, ["rev-parse", "HEAD"]);
  return r.code === 0 ? String(r.stdout ?? "").trim() : undefined;
}

/** Control characters out of anything that reaches the log (git stderr, reasons): no forged lines. */
const clean = (s: unknown) =>
  String(s ?? "")
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .trim()
    .slice(0, 300);
const shortHash = (token: string) => createHash("sha256").update(token).digest("hex").slice(0, 8);

function logger(o: CleanupOptions, now: () => number) {
  return async (msg: string) => {
    const line = `${new Date(now()).toISOString()} ${msg}`;
    o.log?.(line);
    if (o.logFile) await appendFile(o.logFile, line + "\n").catch((e) => o.log?.(`cleanup.log write failed: ${clean((e as Error)?.message)}`));
  };
}

/** Whether commit `sha` is in `branch`. Content that arrived by squash or rebase does not count. */
const isAncestorOf = async (exec: Exec, path: string, sha: string, branch: string): Promise<boolean> =>
  (await exec(path, ["merge-base", "--is-ancestor", sha, `refs/heads/${branch}`])).code === 0;

/** Lists what a cleanup could remove. Only `safeToDelete` nodes whose commits are in their base are offered; everything else is report-only. */
export async function planCleanup(index: BranchIndex, root: string, o: CleanupOptions = {}): Promise<CleanupPlan> {
  const exec = o.exec ?? defaultExec,
    now = o.now ?? Date.now,
    ttl = o.ttlMs ?? 60_000;
  const log = logger(o, now);
  for (const [t, p] of plans) if (now() - p.at > ttl) plans.delete(t);
  const tree = await index.tree(root, { fresh: true });
  const items: CleanupItem[] = [];
  const heads = new Map<string, string>();
  const parents = new Map<BranchNode, BranchNode>();
  for (const n of flatten(tree)) {
    for (const c of n.children) parents.set(c, n);
    if (n.kind === "workspace" || n.kind === "base") continue;
    const h = n.health;
    const removable = h.safeToDelete && !h.live && !h.dirty && !h.unknown && !n.pending;
    const sha = removable ? await head(exec, n.path) : undefined;
    const reasons = h.reasons.map(clean);
    const parent = parents.get(n);
    const base = parent && parent.kind !== "workspace" ? parent.branch : undefined;
    if (removable && sha && n.branch && !(base && (await isAncestorOf(exec, parent!.path, sha, base)))) {
      const why = base
        ? `merged by content only: its commits are not in ${base} (squash or rebase?), so it is not deleted here`
        : "no base branch found for this worktree";
      items.push({
        path: n.path,
        branch: n.branch,
        kind: n.kind,
        action: "report-only",
        reasons: [...reasons.filter((r) => !r.startsWith("safe to delete")), why],
      });
    } else if (removable && sha) {
      heads.set(n.path, sha);
      items.push({ path: n.path, branch: n.branch, kind: n.kind, action: n.branch ? "remove-worktree+branch" : "remove-worktree", reasons });
    } else if (h.stale || h.unmerged || h.dirty || h.unknown || h.orphan || h.live) {
      items.push({ path: n.path, branch: n.branch, kind: n.kind, action: "report-only", reasons });
    }
  }
  const token = randomUUID();
  plans.set(token, { at: now(), root, heads });
  await log(`plan ${shortHash(token)} root=${root} items=${items.map((i) => `${i.action}:${i.branch ?? "-"}@${i.path}`).join(",") || "none"}`);
  return { token, items };
}

/**
 * Removes the selected worktrees and branches when still safe. Never forces: plain git worktree remove and `branch -d` only.
 * Residual risk: between the last re-check and the remove call a live thread could attach to a clean worktree;
 * git itself still refuses a dirty or locked one. Every removal logs `branch @ sha` so the branch is recoverable from the reflog.
 */
export async function applyCleanup(index: BranchIndex, root: string, token: string, selectedPaths: string[], o: CleanupOptions = {}): Promise<CleanupResult[]> {
  const exec = o.exec ?? defaultExec,
    now = o.now ?? Date.now,
    ttl = o.ttlMs ?? 60_000;
  const log = logger(o, now);
  const paths = [...new Set(selectedPaths)];
  const plan = plans.get(token);
  const refuseAll = async (reason: string) => {
    const res = paths.map((path): CleanupResult => ({ path, ok: false, outcome: "refused", removedWorktree: false, removedBranch: false, reason }));
    for (const r of res) await log(`refuse ${r.path}: ${reason}`);
    return res;
  };
  if (!plan) return refuseAll("unknown or already used plan token");
  // A wrong root must not burn a valid token.
  if (plan.root !== root) return refuseAll("plan token belongs to another workspace root");
  plans.delete(token);
  if (now() - plan.at > ttl) return refuseAll("plan token expired");

  const results: CleanupResult[] = [];
  let anchor: string | undefined;
  try {
    const tree = await index.tree(root, { fresh: true });
    const nodes = new Map<string, BranchNode>();
    const parents = new Map<string, BranchNode>();
    const depth = new Map<string, number>();
    const walk = (n: BranchNode, p?: BranchNode) => {
      nodes.set(n.path, n);
      depth.set(n.path, p ? depth.get(p.path)! + 1 : 0);
      if (p) parents.set(n.path, p);
      for (const c of n.children) walk(c, n);
    };
    walk(tree);
    anchor = flatten(tree).find((n) => n.kind === "base")?.path;
    // Deepest tree node first: a sub-agent is removed before the thread it hangs under, so a parent is never touched while a child still exists.
    const ordered = [...paths].sort((a, b) => (depth.get(b) ?? 0) - (depth.get(a) ?? 0));
    for (const path of ordered) {
      const node = nodes.get(path);
      const fail = async (reason: string, extra: Partial<CleanupResult> = {}) => {
        const r = clean(reason);
        await log(`refuse ${path}: ${r}`);
        results.push({ path, branch: node?.branch, ok: false, outcome: "refused", removedWorktree: false, removedBranch: false, reason: r, ...extra });
      };
      try {
        if (node && !node.branch && node.kind !== "base" && node.kind !== "workspace") {
          await fail("detached HEAD");
          continue;
        }
        const planned = plan.heads.get(path);
        if (!node || !planned) {
          await fail("not part of the plan or no longer exists");
          continue;
        }
        if (node.kind === "workspace" || node.kind === "base") {
          await fail("base and workspace are never removed");
          continue;
        }
        if (!anchor) {
          await fail("no base worktree found");
          continue;
        }
        const h = node.health;
        if (!h.safeToDelete || h.live || h.dirty || h.unknown || node.pending) {
          await fail(`no longer safe to delete: ${h.reasons.join("; ") || "state changed"}`);
          continue;
        }
        // The node's own base: the base node for a thread, the parent thread's branch for a sub-agent.
        const parent = parents.get(path);
        if (node.branch && (!parent || parent.kind === "workspace" || !parent.branch)) {
          await fail("no base branch found for this worktree");
          continue;
        }
        if (node.branch && parent?.branch) {
          if (!(await isAncestorOf(exec, parent.path, planned, parent.branch))) {
            await fail(`git does not consider ${planned.slice(0, 8)} merged into ${parent.branch} (squash or rebase?); not force-deleting`);
            continue;
          }
        }
        if ((await head(exec, path)) !== planned) {
          await fail("HEAD moved since the plan");
          continue;
        }
        const st = await exec(path, ["status", "--porcelain", "--untracked-files=all"]);
        if (st.code !== 0) {
          await fail(`could not read worktree status: ${clean(st.stderr)}`);
          continue;
        }
        if (String(st.stdout ?? "").trim() !== "") {
          await fail("worktree is dirty");
          continue;
        }
        const rm = await exec(anchor, ["worktree", "remove", path]);
        if (rm.code !== 0) {
          await fail(`git refused to remove the worktree: ${clean(rm.stderr)}`);
          continue;
        }
        await log(`removed worktree ${path} (${node.branch ?? "detached"} @ ${planned})`);
        let removedBranch = false;
        if (node.branch) {
          // git -d judges "merged" against the HEAD of the worktree it runs in, so run it in the node's own base.
          const br = await exec(parent?.path ?? anchor, ["branch", "-d", node.branch]);
          if (br.code !== 0) {
            const reason = `worktree removed, branch ${node.branch} kept (git branch -d refused: ${clean(br.stderr)})`;
            await log(`partial ${path}: ${reason}; branch still at ${planned}`);
            results.push({ path, branch: node.branch, ok: false, outcome: "partial", removedWorktree: true, removedBranch: false, reason });
            continue;
          }
          removedBranch = true;
          await log(`deleted branch ${node.branch} @ ${planned}`);
        }
        results.push({ path, branch: node.branch, ok: true, outcome: "removed", removedWorktree: true, removedBranch });
      } catch (e) {
        await fail(`unexpected error: ${(e as Error)?.message}`);
      }
    }
  } catch (e) {
    for (const path of paths)
      if (!results.some((r) => r.path === path))
        results.push({
          path,
          ok: false,
          outcome: "refused",
          removedWorktree: false,
          removedBranch: false,
          reason: clean(`unexpected error: ${(e as Error)?.message}`),
        });
  } finally {
    try {
      if (anchor) {
        await exec(anchor, ["worktree", "prune"]);
        await log("pruned worktrees");
      }
    } catch {
      /* best effort */
    }
    index.invalidate();
  }
  return results;
}
