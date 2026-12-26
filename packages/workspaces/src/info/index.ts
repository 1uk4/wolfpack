/**
 * Header git tree: read-only git facts about a thread's workspace (summary `workspace`, and the status route behind the
 * header popover). Every call is an `execFile git` with a timeout, and answers are cached for a few seconds so a busy
 * header (a refresh per thread-updated / turn end / focus) does not fork git each time.
 */
import { realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { gitRaw } from "../git.js";
import { insideGitCheckout } from "../workspace-file.js";
import type { ThreadGit, ThreadWorkspace, WorkspaceBranch, WorkspaceBranches, WorkspaceStatus } from "@wolfpack/protocol";

const GIT_TIMEOUT_MS = 5000;
const MAX_DIRTY = 200;
const COMMITS = 5;
const MAX_BRANCHES = 40;
/** `<feature>--<agent>-<hex>`: the branch of a subagent worktree. */
const TASK_BRANCH = /^(.+)--.+-[0-9a-f]{6,}$/;

/** Branch name to the worktree directory holding it, from `git worktree list --porcelain`. */
function worktreePaths(porcelain: string): Map<string, string> {
  const out = new Map<string, string>();
  let path = "";
  for (const line of porcelain.split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice(9);
    else if (line.startsWith("branch refs/heads/") && path) out.set(line.slice(18), path);
  }
  return out;
}

async function run(cwd: string, args: string[]): Promise<{ code: number; stdout: string }> {
  // Outside a git checkout no git runs: the answer is the one git gives there (exit 128).
  if (!insideGitCheckout(cwd)) return { code: 128, stdout: "" };
  const r = await gitRaw(cwd, args, { timeoutMs: GIT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, noOptionalLocks: true });
  return { code: r.code, stdout: r.stdout.toString("utf8") };
}

const real = (p: string): string => {
  try {
    return realpathSync.native(p);
  } catch {
    return resolve(p);
  }
};

/** Map `items` with at most `limit` calls in flight, keeping order. */
async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export class GitInfo {
  private readonly cache = new Map<string, { at: number; value: Promise<unknown> }>();

  constructor(private readonly ttlMs = 5000) {}

  private cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.value as Promise<T>;
    const value = fn();
    this.cache.set(key, { at: Date.now(), value });
    if (this.cache.size > 200) for (const [k, v] of this.cache) if (Date.now() - v.at >= this.ttlMs) this.cache.delete(k);
    return value;
  }

  /** The checked-out branch of `dir` ("HEAD" when detached), or undefined when `dir` is not in a git checkout. */
  branchOf(dir: string): Promise<string | undefined> {
    return this.cached(`branch\0${dir}`, async () => {
      const r = await run(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
      if (r.code === 0) return r.stdout.trim() || undefined;
      // An unborn branch has no HEAD yet: ask for the symbolic name.
      const u = await run(dir, ["symbolic-ref", "--short", "HEAD"]);
      return u.code === 0 ? u.stdout.trim() || undefined : undefined;
    });
  }

  /** The thread's workspace at `dir`, or undefined when it is not in a git checkout. `base` is passed through. */
  workspaceOf(dir: string, base?: string): Promise<ThreadWorkspace | undefined> {
    return this.cached(`ws\0${dir}\0${base ?? ""}`, async () => {
      const top = await run(dir, ["rev-parse", "--show-toplevel", "--git-common-dir"]);
      if (top.code !== 0) return undefined;
      const [t, common] = top.stdout.split("\n").map((s) => s.trim());
      if (!t || !common) return undefined;
      const toplevel = real(t);
      const commonDir = real(resolve(dir, common));
      const mainDir = basename(commonDir) === ".git" ? dirname(commonDir) : toplevel;
      const branch = await this.branchOf(dir);
      if (!branch) return undefined;
      return { repo: basename(mainDir), toplevel, ...(base ? { base } : {}), branch, path: real(dir), isWorktree: toplevel !== real(mainDir) };
    });
  }

  /** Branch of the repo's main checkout (what a feature branch was cut from when nothing was recorded). */
  async mainBranch(dir: string): Promise<string | undefined> {
    const top = await run(dir, ["rev-parse", "--git-common-dir"]);
    if (top.code !== 0) return undefined;
    const commonDir = real(resolve(dir, top.stdout.trim()));
    return this.branchOf(basename(commonDir) === ".git" ? dirname(commonDir) : dir);
  }

  /** The lean git row of the checkout at `ws.path` (branch, base, ahead/behind, dirty count, head), cached like `status`. */
  row(ws: ThreadWorkspace): Promise<Exclude<ThreadGit, { worktree: null }>> {
    return this.cached(`row\0${ws.path}\0${ws.base ?? ""}`, async () => {
      const [counts, dirty, head] = await Promise.all([
        ws.base ? run(ws.path, ["rev-list", "--left-right", "--count", `${ws.base}...HEAD`]) : Promise.resolve({ code: 1, stdout: "" }),
        run(ws.path, ["status", "--porcelain=v1", "--untracked-files=normal"]),
        run(ws.path, ["log", "-1", "--format=%H%x1f%s"]),
      ]);
      const [behind, ahead] =
        counts.code === 0
          ? counts.stdout
              .trim()
              .split(/\s+/)
              .map((n) => Number(n) || 0)
          : [0, 0];
      const changed = dirty.stdout.split("\n").filter((l) => l.length > 3).length;
      const [sha, subject = ""] = head.stdout.trim().split("\x1f");
      return {
        branch: ws.branch,
        ...(ws.base ? { base: ws.base } : {}),
        ahead: ahead ?? 0,
        behind: behind ?? 0,
        dirty: changed > 0,
        changed,
        head: sha ? { sha, subject } : null,
      };
    });
  }

  /** Live state of the checkout at `ws.path`: ahead/behind `ws.base`, dirty files, last commits. */
  status(ws: ThreadWorkspace, children: WorkspaceStatus["children"]): Promise<WorkspaceStatus> {
    return this.cached(`status\0${ws.path}\0${ws.base ?? ""}`, async () => {
      const [counts, dirty, log] = await Promise.all([
        ws.base ? run(ws.path, ["rev-list", "--left-right", "--count", `${ws.base}...HEAD`]) : Promise.resolve({ code: 1, stdout: "" }),
        run(ws.path, ["status", "--porcelain=v1", "--untracked-files=normal"]),
        run(ws.path, ["log", `-${COMMITS}`, "--format=%H%x1f%s%x1f%cI"]),
      ]);
      const [behind, ahead] =
        counts.code === 0
          ? counts.stdout
              .trim()
              .split(/\s+/)
              .map((n) => Number(n) || 0)
          : [0, 0];
      return {
        branch: ws.branch,
        ahead: ahead ?? 0,
        behind: behind ?? 0,
        dirty: dirty.stdout
          .split("\n")
          .filter((l) => l.length > 3)
          .slice(0, MAX_DIRTY)
          .map((l) => ({ status: l.slice(0, 2), path: l.slice(3) })),
        commits: log.stdout
          .split("\n")
          .filter(Boolean)
          .map((l) => {
            const [sha = "", subject = "", at = ""] = l.split("\x1f");
            return { sha, subject, at };
          }),
        children,
      };
    });
  }

  /**
   * The branch tree of the repo at `mainDir`: the home branch, feature branches (children of home) and subagent task
   * branches (children of their feature), each with ahead/behind home and merged state. At most 40 branches, newest first.
   */
  branches(mainDir: string, home: string, workspace: string): Promise<WorkspaceBranches> {
    return this.cached(`branches\0${mainDir}\0${home}`, async () => {
      const [refs, trees, merged] = await Promise.all([
        run(mainDir, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)%00%(objectname:short)%00%(contents:subject)", "refs/heads"]),
        run(mainDir, ["worktree", "list", "--porcelain"]),
        run(mainDir, ["branch", "--merged", home, "--format=%(refname:short)"]),
      ]);
      const paths = worktreePaths(trees.stdout);
      const mergedSet = new Set(
        merged.stdout
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean),
      );
      const all = refs.stdout
        .split("\n")
        .filter(Boolean)
        .map((l) => {
          const [name = "", tip = "", subject = ""] = l.split("\0");
          return { name, tip, subject };
        });
      const names = new Set(all.map((r) => r.name));
      const rows = [...all.filter((r) => r.name === home), ...all.filter((r) => r.name !== home).slice(0, MAX_BRANCHES)];
      const out: WorkspaceBranch[] = await pool(rows, 6, async (r) => {
        const isHome = r.name === home;
        const task = isHome ? null : TASK_BRANCH.exec(r.name);
        const kind = isHome ? "home" : task ? "task" : "feature";
        const parent = isHome ? null : task && names.has(task[1]!) ? task[1]! : home;
        let ahead = 0;
        let behind = 0;
        if (!isHome) {
          const c = await run(mainDir, ["rev-list", "--left-right", "--count", `${home}...${r.name}`]);
          if (c.code === 0)
            [behind = 0, ahead = 0] = c.stdout
              .trim()
              .split(/\s+/)
              .map((n) => Number(n) || 0);
        }
        return {
          name: r.name,
          kind,
          parent,
          path: paths.get(r.name) ?? null,
          ahead,
          behind,
          merged: !isHome && mergedSet.has(r.name),
          tip: r.tip,
          ...(r.subject ? { subject: r.subject } : {}),
        } satisfies WorkspaceBranch;
      });
      return { workspace, home, branches: out };
    });
  }
}
