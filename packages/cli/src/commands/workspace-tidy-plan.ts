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
export function targetDir(root: string, wolf: string, mainPath: string): string | null {
  const rel = path.relative(root, mainPath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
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
      if (input.running === null && !w.main) rows.push(row("skip", "running threads unknown"));
      else if (input.running?.includes(w.path)) rows.push(row("skip", "thread running"));
      else if (w.dirty) rows.push(row("skip", "dirty"));
      else if (w.locked) rows.push(row("skip", "locked"));
      else if (w.midOp) rows.push(row("skip", "mid-rebase or merge"));
      else if (input.exists(to) && !(w.main && path.dirname(to) === w.path) || claimed.has(to)) rows.push(row("skip", "target exists"));
      else { claimed.add(to); rows.push(row("move", "")); }
    }
  }
  return rows;
}

/** Minimal workspace.yaml text for a workspace folder. */
export function minimalWorkspaceYaml(name: string, domain: string, repoCount: number): string {
  return `name: ${name}\ndomain: ${domain}\nadapter:\n  kind: ${repoCount === 1 ? "git" : "folder"}\n`;
}
