import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import type { BranchNode } from "../ports/workspace.js";
import { type DiscoveredWorkspace } from "@wolfpack/workspaces";
import { workspace } from "../adapters/workspace.js";
const { discoverWorkspaces, listRepos, workspaceOfPath } = workspace();

/** One workspace this wolfd serves. The default context is the one `opts.workspace` names. */
export type WsContext = Pick<DiscoveredWorkspace, "name" | "domain" | "dir" | "homeCheckout"> & {
  /** The wolf this wolfd serves: `listRepos` picks the wolf-named worktree first. */
  wolf?: string;
};

/** Thread `workspace` value of the home thread: it belongs to every workspace. */
export const HOME_THREAD_WORKSPACE = "*";

export function loadContexts(root: string | undefined, wolfName?: string): Map<string, WsContext> {
  const m = new Map<string, WsContext>();
  if (!root) return m;
  for (const w of discoverWorkspaces(root, wolfName))
    m.set(w.name, {
      name: w.name,
      domain: w.domain,
      dir: w.dir,
      ...(wolfName ? { wolf: wolfName } : {}),
      ...(w.homeCheckout ? { homeCheckout: w.homeCheckout } : {}),
    });
  return m;
}

/** An unknown or missing name falls back to the default context. */
export function resolveContext(ctxs: Map<string, WsContext>, name: string | null | undefined, fallback: WsContext | undefined): WsContext | undefined {
  return (name ? ctxs.get(name) : undefined) ?? fallback;
}

const realOr = (p: string): string | undefined => {
  try {
    return realpathSync(p);
  } catch {
    return undefined;
  }
};
const within = (real: string, base: string) => real === base || real.startsWith(base.endsWith(sep) ? base : base + sep);

/** Every context dir plus every git repo root inside it. With `workspacesRoot`, each dir and repo must also resolve (realpath) inside it. */
export function contextRoots(ctxs: Map<string, WsContext>, workspacesRoot?: string): string[] {
  const out = new Set<string>();
  const base = workspacesRoot ? realOr(workspacesRoot) : undefined;
  if (workspacesRoot && !base) return [];
  const ok = (p: string) => {
    if (!base) return true;
    const r = realOr(p);
    return !!r && within(r, base);
  };
  for (const c of ctxs.values()) {
    if (!existsSync(c.dir) || !ok(c.dir)) continue; // a removed folder is no root
    out.add(c.dir);
    for (const r of listRepos(c.dir, c.wolf)) if (r.kind === "git" && existsSync(join(c.dir, r.rel)) && ok(join(c.dir, r.rel))) out.add(join(c.dir, r.rel));
  }
  return [...out];
}

export interface ContextScan {
  contexts: Map<string, WsContext>;
  roots: string[];
}
export interface ContextCacheOptions {
  ttlMs?: number;
  now?: () => number;
  /** Runs the refresh off the request path. */
  schedule?: (f: () => void) => void;
  scan: () => ContextScan;
  /** Called after each refresh (drop anything derived from the old contexts). */
  onRefresh?: () => void;
}

/** Contexts and their roots, scanned once and then refreshed in the background once older than `ttlMs`; a request never waits for a rescan after the first. */
export function createContextCache(o: ContextCacheOptions) {
  const ttl = o.ttlMs ?? 10_000;
  const now = o.now ?? Date.now;
  const schedule =
    o.schedule ??
    ((f: () => void) => {
      const h = setTimeout(f, 0);
      h.unref?.();
    });
  let entry: { at: number; v: ContextScan } | undefined;
  let pending = false;
  const refresh = () => {
    entry = { at: now(), v: o.scan() };
    o.onRefresh?.();
  };
  const get = (): ContextScan => {
    if (!entry) {
      refresh();
      return entry!.v;
    }
    if (now() - entry.at >= ttl && !pending) {
      pending = true;
      schedule(() => {
        try {
          refresh();
        } finally {
          pending = false;
        }
      });
    }
    return entry.v;
  };
  return {
    contexts: () => get().contexts,
    roots: () => get().roots,
    /** A worktree appeared or went: the next read serves the old data once and rescans in the background. */
    invalidate: () => {
      if (entry) entry.at = Number.NEGATIVE_INFINITY;
    },
  };
}

/** Thread workspace names by key. Only a real match is kept: the fallback is recomputed, so a workspace discovered later is picked up. */
export function createWorkspaceNameCache() {
  const m = new Map<string, string>();
  return {
    resolve(key: string, ctxs: Map<string, WsContext>, t: Parameters<typeof threadWorkspace>[1], fallback: string | undefined): string | undefined {
      const hit = m.get(key);
      if (hit) return hit;
      const n = threadWorkspace(ctxs, t, undefined);
      if (n) {
        m.set(key, n);
        return n;
      }
      return fallback;
    },
    clear: () => m.clear(),
  };
}

/** Workspace of a thread: its worktree's path, else its main worktree's path (`mainDir`), else the default. Home threads are "*". */
export function threadWorkspace(
  ctxs: Map<string, WsContext>,
  t: { home?: boolean; path?: string; mainDir?: () => string | undefined },
  fallback: string | undefined,
): string | undefined {
  if (t.home) return HOME_THREAD_WORKSPACE;
  const list = [...ctxs.values()];
  if (t.path) {
    const n = workspaceOfPath(list, t.path);
    if (n) return n;
  }
  const main = t.mainDir?.();
  if (main) {
    const n = workspaceOfPath(list, main);
    if (n) return n;
  }
  return fallback;
}

const WATCH_PER_ROOT = 4000;
const WATCH_PER_PROCESS = 6000;
/** Watchers each active root may use; Linux serves at most two roots at once. */
export const watcherBudget = (activeRoots: number): number => Math.min(WATCH_PER_ROOT, Math.floor(WATCH_PER_PROCESS / Math.max(1, activeRoots)));
export const maxActiveRoots = (platform: string = process.platform): number => (platform === "linux" ? 2 : Number.POSITIVE_INFINITY);

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Read-only folder tree: directories and files with sizes, no git. Skips dot-git and node_modules. */
export function fileTree(dir: string, depth = 3): BranchNode {
  const node: BranchNode = { kind: "folder", path: dir, stats: { files: 0, lines: 0, testLines: 0 }, health: noHealth(), children: [], computedAt: Date.now() };
  let entries: import("node:fs").Dirent[] = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return node;
  }
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (e.name === ".git" || e.name === "node_modules") continue;
    const p = join(dir, e.name);
    if (e.isDirectory() && depth > 0) node.children.push(fileTree(p, depth - 1));
    else if (e.isFile()) node.stats.files++;
  }
  for (const c of node.children) node.stats.files += c.stats.files;
  return node;
}

const noHealth = () => ({
  stale: false,
  unmerged: false,
  dirty: false,
  orphan: false,
  unknown: false,
  live: false,
  safeToDelete: false,
  reasons: [] as string[],
});

/**
 * Tree of a workspace. A repo, or a workspace whose only repo is its home checkout, keeps the repo tree.
 * A multi-repo workspace is a root named after it with one child per repo; plain folders are `kind: "folder"` nodes. Never throws on a non-git dir.
 */
export async function workspaceTreeOf(ctx: WsContext, repoTree: (dir: string) => Promise<BranchNode>): Promise<BranchNode> {
  const repos = listRepos(ctx.dir, ctx.wolf);
  const git = repos.filter((r) => r.kind === "git");
  if (existsSync(join(ctx.dir, ".git"))) return repoTree(ctx.dir);
  const only = git.length === 1 && repos.every((r) => r.kind === "git" || r.rel.startsWith(git[0]!.rel + "/")) ? git[0] : undefined;
  if (only) return repoTree(join(ctx.dir, only.rel));
  if (git.length === 0) {
    const t = fileTree(ctx.dir);
    return { ...t, kind: "workspace", branch: ctx.name };
  }
  const root: BranchNode = {
    kind: "workspace",
    branch: ctx.name,
    path: ctx.dir,
    stats: { files: 0, lines: 0, testLines: 0 },
    health: noHealth(),
    children: [],
    computedAt: Date.now(),
  };
  for (const r of repos) {
    if (r.rel.includes("/") && repos.some((o) => o.kind === "git" && r.rel.startsWith(o.rel + "/"))) continue;
    const p = join(ctx.dir, r.rel);
    if (r.kind === "folder") {
      if (isDir(p)) root.children.push({ ...fileTree(p, 1), branch: r.name });
      continue;
    }
    try {
      root.children.push(await repoTree(p));
    } catch {
      root.children.push({ ...fileTree(p, 0), kind: "folder", branch: r.name });
    }
  }
  return root;
}
