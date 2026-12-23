/** Workspace discovery under a wolf's workspaces root, and a git-free scan of the repos inside one workspace. */
import { existsSync, readFileSync, realpathSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AdapterKind } from "@wolfpack/work";
import { WORKSPACE_FILE, readWorkspaceFile } from "./workspace-file.js";

export interface DiscoveredWorkspace {
  name: string;
  domain: string;
  /** The workspace folder (a direct child of the root). */
  dir: string;
  adapterKind: AdapterKind;
  yamlPath: string;
  /** Set when the yaml lives in a git checkout one level down (`<dir>/<x>`). */
  homeCheckout?: string;
}

export interface WorkspaceRepo {
  name: string;
  /** Path relative to the workspace dir, with `/` separators. */
  rel: string;
  kind: "git" | "folder";
}

const subdirs = (dir: string): string[] => {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory()) /* symlinks are skipped: a link must not pull a foreign dir into a workspace */
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
};
const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Scan the direct children of `root` for a workspace.yaml (at the child, else in a checkout one level down). Unreadable yaml is skipped. */
export function discoverWorkspaces(root: string, wolfName?: string): DiscoveredWorkspace[] {
  const out: DiscoveredWorkspace[] = [];
  for (const child of subdirs(root)) {
    const dir = join(root, child);
    let yamlPath = join(dir, WORKSPACE_FILE);
    let homeCheckout: string | undefined;
    if (!existsSync(yamlPath)) {
      const subs = subdirs(dir).filter((x) => existsSync(join(dir, x, WORKSPACE_FILE)));
      const pick = wolfName && subs.includes(wolfName) ? wolfName : subs[0];
      if (!pick) continue;
      homeCheckout = join(dir, pick);
      yamlPath = join(homeCheckout, WORKSPACE_FILE);
    }
    try {
      const f = readWorkspaceFile(yamlPath);
      out.push({ name: f.name, domain: f.domain, dir, adapterKind: f.adapter.kind, yamlPath, ...(homeCheckout ? { homeCheckout } : {}) });
    } catch {
      /* not a usable workspace file */
    }
  }
  return out;
}

const isGitRepo = (p: string) => existsSync(join(p, ".git")) || (existsSync(join(p, "HEAD")) && isDir(join(p, "objects")));

/** A linked worktree: `.git` is a file pointing into `<main>/.git/worktrees/<x>`. Returns its git dir and the main repo root, or undefined. */
const linkedInfo = (p: string): { gitdir: string; main: string } | undefined => {
  try {
    const g = join(p, ".git");
    if (!statSync(g).isFile()) return undefined;
    const m = /^gitdir:\s*(.*[\\/]worktrees[\\/][^\\/]+)\s*$/m.exec(readFileSync(g, "utf8"));
    if (!m) return undefined;
    const gitdir = m[1]!.trim();
    const common = gitdir.replace(/[\\/]worktrees[\\/][^\\/]+$/, "");
    return { gitdir, main: dirname(common) };
  } catch {
    return undefined;
  }
};
const branchOf = (gitdir: string): string | undefined => {
  try {
    return /^ref:\s*refs\/heads\/(.+?)\s*$/m.exec(readFileSync(join(gitdir, "HEAD"), "utf8"))?.[1];
  } catch {
    return undefined;
  }
};

/** Repos and plain folders in a workspace, at most 2 levels deep, without running git. Repos are not descended into. A linked worktree is skipped when its main repo is listed in the workspace; when the main repo is outside, the worktrees of one main repo yield a single entry (the one named `wolfName`, else on branch `wolf/<wolfName>`, else without a `feat-` prefix, else the first by name). Sorted by `rel`. */
export function listRepos(dir: string, wolfName?: string): WorkspaceRepo[] {
  const out: WorkspaceRepo[] = [];
  const real = (() => {
    try {
      return realpathSync(dir);
    } catch {
      return dir;
    }
  })().replace(/\/$/, "");
  const groups = new Map<string, { name: string; rel: string; gitdir: string }[]>();
  const walk = (base: string, rel: string, depth: number): boolean => {
    let found = false;
    for (const name of subdirs(base)) {
      if (name === ".git") continue;
      const p = join(base, name);
      const r = rel ? `${rel}/${name}` : name;
      const lw = linkedInfo(p);
      if (lw) {
        const inside = lw.main === real || lw.main.startsWith(real + "/");
        if (!inside) {
          const l = groups.get(lw.main) ?? [];
          l.push({ name, rel: r, gitdir: lw.gitdir });
          groups.set(lw.main, l);
          found = true;
        }
        continue;
      }
      if (isGitRepo(p)) {
        out.push({ name, rel: r, kind: "git" });
        found = true;
        continue;
      }
      const at = out.length;
      const below = depth < 2 ? walk(p, r, depth + 1) : false;
      if (depth === 1 || below) out.splice(at, 0, { name, rel: r, kind: "folder" });
      found = found || below;
    }
    return found;
  };
  walk(dir, "", 1);
  for (const l of groups.values()) {
    const pick =
      (wolfName && l.find((x) => x.name === wolfName)) ||
      (wolfName && l.find((x) => branchOf(x.gitdir) === `wolf/${wolfName}`)) ||
      l.find((x) => !x.name.startsWith("feat-")) ||
      l[0]!;
    out.push({ name: pick.name, rel: pick.rel, kind: "git" });
  }
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

/** Name of the workspace whose dir is a path prefix of `p` (longest wins), or undefined. Pure; callers pass realpaths. */
export function workspaceOfPath(workspaces: { name: string; dir: string }[], p: string): string | undefined {
  let best: { name: string; len: number } | undefined;
  for (const w of workspaces) {
    const d = w.dir.endsWith("/") ? w.dir : w.dir + "/";
    if ((p === w.dir || p.startsWith(d)) && (!best || w.dir.length > best.len)) best = { name: w.name, len: w.dir.length };
  }
  return best?.name;
}
