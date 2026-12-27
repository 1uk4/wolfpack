/**
 * Pure planner for `wolfpack workspace tidy` (work-wolfpack-f4a2Y70): which worktrees sit outside the workspace folder of their repo,
 * and where they should go. No I/O: the caller gathers plain data (workspace-tidy.ts).
 */
import path from "node:path";

export interface TidyWorktree {
  path: string;
  main: boolean;
  dirty: boolean;
  locked: boolean;
  /** Mid-rebase, merge, cherry-pick or bisect. */
  midOp: boolean;
}
export interface TidyRepo {
  commonDir: string;
  worktrees: TidyWorktree[];
}
export interface TidyRow {
  from: string;
  to: string;
  action: "move" | "skip";
  reason: string;
  /** True when the main worktree itself moves (a repo sitting directly at the workspace level). */
  main?: boolean;
}
export interface TidyInput {
  root: string;
  wolf: string;
  repos: TidyRepo[];
  /** Paths of worktrees whose thread is running; null when that state could not be read. */
  running: string[] | null;
  /** Paths that exist on disk (for the "target already exists" rule). */
  exists: (p: string) => boolean;
}

/** The folder worktrees of this repo belong in, or null when the main worktree is outside root. */
function targetDir(root: string, wolf: string, mainPath: string): string | null {
  const rel = path.relative(root, mainPath);
  if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) return null;
  const parts = rel.split(path.sep);
  return parts.length === 1 ? path.join(root, parts[0]!, wolf) : path.join(root, parts[0]!);
}

export function planTidy(input: TidyInput): TidyRow[] {
  const rows: TidyRow[] = [];
  const claimed = new Set<string>();
  for (const repo of input.repos) {
    const main = repo.worktrees.find((w) => w.main);
    if (!main) continue;
    const dir = targetDir(input.root, input.wolf, main.path);
    if (!dir) continue;
    const mainMoves = path.dirname(main.path) === input.root;
    // The main worktree goes first: linked ones land beside its new home.
    const ordered = [main, ...repo.worktrees.filter((w) => !w.main)];
    for (const w of ordered) {
      const to = w.main ? (mainMoves ? dir : main.path) : path.join(dir, path.basename(w.path));
      if (path.resolve(w.path) === path.resolve(to) || (w.main && !mainMoves)) continue;
      const row = (action: "move" | "skip", reason: string): TidyRow => ({ from: w.path, to, action, reason, ...(w.main ? { main: true } : {}) });
      if (input.running === null) rows.push(row("skip", "running threads unknown"));
      else if (input.running.some((r) => r === w.path || r.startsWith(w.path + path.sep))) rows.push(row("skip", "thread running"));
      else if (w.dirty) rows.push(row("skip", "dirty"));
      else if (w.locked) rows.push(row("skip", "locked"));
      else if (w.midOp) rows.push(row("skip", "mid-rebase or merge"));
      else if ((input.exists(to) && !(w.main && path.dirname(to) === w.path)) || claimed.has(to)) rows.push(row("skip", "target exists"));
      else {
        claimed.add(to);
        rows.push(row("move", ""));
      }
    }
  }
  return rows;
}

/** Minimal workspace.yaml text for a workspace folder. */
export function minimalWorkspaceYaml(name: string, domain: string, repoCount: number): string {
  return `name: ${name}\ndomain: ${domain}\nadapter:\n  kind: ${repoCount === 1 ? "git" : "folder"}\n`;
}

export interface WsDirAction {
  dir: string;
  action: "write" | "remove";
  /** Text of the workspace.yaml to write (action "write"). */
  yaml?: string;
}
export interface WsDirInput {
  root: string;
  wolf: string;
  repos: TidyRepo[];
  rows: TidyRow[];
  /** Workspace folders under root, with their direct child directories. */
  dirs: Array<{ path: string; children: string[] }>;
  hasYaml: (file: string) => boolean;
}

/**
 * Per workspace folder, after the planned moves: write a minimal workspace.yaml when none is found (at <ws>, <ws>/<wolf>, or a direct child
 * checkout), or remove the folder when it only held worktrees that all move out.
 */
export function planWorkspaceDirs(input: WsDirInput): WsDirAction[] {
  const movedFrom = new Set(input.rows.filter((r) => r.action === "move").map((r) => r.from));
  const mainMoves = new Map(input.rows.filter((r) => r.action === "move" && r.main).map((r) => [r.from, r.to]));
  const mains = input.repos.map((r) => r.worktrees.find((w) => w.main)?.path).filter((p): p is string => !!p);
  const out: WsDirAction[] = [];
  for (const d of input.dirs) {
    const inside = (p: string) => p.startsWith(d.path + path.sep);
    const final = mains.map((m) => ({ now: m, end: mainMoves.get(m) ?? m })).filter((m) => inside(m.end) || m.end === d.path || m.now === d.path);
    const staying = d.children.filter((c) => !movedFrom.has(c));
    if (!final.length && !staying.length && !input.hasYaml(path.join(d.path, "workspace.yaml"))) {
      out.push({ dir: d.path, action: "remove" });
      continue;
    }
    const direct = final.filter((m) => path.dirname(m.end) === d.path).sort((a, b) => a.end.localeCompare(b.end));
    const found =
      input.hasYaml(path.join(d.path, "workspace.yaml")) ||
      input.hasYaml(path.join(d.path, input.wolf, "workspace.yaml")) ||
      direct.some((m) => input.hasYaml(path.join(m.end, "workspace.yaml")) || input.hasYaml(path.join(m.now, "workspace.yaml"))) ||
      final.some((m) => m.now === d.path && input.hasYaml(path.join(m.now, "workspace.yaml")));
    if (!found) {
      const name = path.basename(d.path);
      out.push({ dir: d.path, action: "write", yaml: minimalWorkspaceYaml(name, name, final.length) });
    }
  }
  return out;
}
