/** `workspace tidy [--apply] [--wolf <name>]` (work-wolfpack-f4a2Y70): thin I/O around the pure planner in workspace-tidy-plan.ts. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CliError } from "../cli/errors.js";
import { planTidy, planWorkspaceDirs, type TidyRepo, type TidyRow, type TidyWorktree } from "./workspace-tidy-plan.js";

export interface TidyDeps {
  root: string;
  wolf: string;
  apply: boolean;
  /** Paths of running threads' worktrees; null = unknown (skips every worktree). */
  running: string[] | null;
  confirm: (question: string) => Promise<boolean>;
  out: (s: string) => void;
}

const git = (cwd: string, args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};
/** Dot-directories (.git, .wolfpack, ...) are never workspaces or repo folders, so they are skipped. */
const kids = (d: string) => {
  try {
    return fs
      .readdirSync(d)
      .filter((n) => !n.startsWith("."))
      .map((n) => path.join(d, n))
      .filter(isDir);
  } catch {
    return [];
  }
};

function inspect(wtPath: string, main: boolean, locked: boolean): TidyWorktree {
  const gp = (n: string) => path.resolve(wtPath, git(wtPath, ["rev-parse", "--git-path", n]).trim());
  return {
    path: wtPath,
    main,
    locked,
    dirty: git(wtPath, ["status", "--porcelain"]).trim() !== "",
    midOp: ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "BISECT_LOG"].some((n) => fs.existsSync(gp(n))),
  };
}

/** The worktrees git lists for the repo at `dir`, each inspected now. */
function listWorktrees(dir: string): TidyWorktree[] {
  const worktrees: TidyWorktree[] = [];
  git(dir, ["worktree", "list", "--porcelain"])
    .split("\n\n")
    .map((b) => b.split("\n"))
    .forEach((lines, i) => {
      const p = lines.find((l) => l.startsWith("worktree "))?.slice(9);
      if (p && isDir(p))
        worktrees.push(
          inspect(
            fs.realpathSync(p),
            i === 0,
            lines.some((l) => l.startsWith("locked")),
          ),
        );
    });
  return worktrees;
}

/** Every repo whose main worktree has a .git directory at depth 1 or 2 under root, with its worktrees. */
function discoverRepos(root: string): TidyRepo[] {
  const repos: TidyRepo[] = [];
  for (const d1 of kids(root)) {
    for (const dir of isDir(path.join(d1, ".git")) ? [d1] : kids(d1).filter((k) => isDir(path.join(k, ".git")))) {
      const worktrees = listWorktrees(dir);
      repos.push({ commonDir: fs.realpathSync(path.join(dir, ".git")), worktrees });
    }
  }
  return repos;
}

function renderPlan(rows: TidyRow[]): string {
  if (!rows.length) return "Nothing to tidy.";
  return rows.map((r) => `${r.action === "move" ? "move" : "skip"}\t${r.from}\t->\t${r.to}${r.reason ? `\t(${r.reason})` : ""}`).join("\n");
}

/** Worktrees of open threads (not closed, not archived) from the den's wolfd/threads.json; null when the den cannot be read. Read-only. */
export function readRunning(den: string, activeChildrenOnly = false): string[] | null {
  // (prune counts a sub-agent as in use only while it is queued, running or waiting; tidy protects every recorded one)
  const inUse = (state: unknown) => !activeChildrenOnly || state === "queued" || state === "running" || state === "waiting";
  if (!isDir(den)) return null;
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(den, "wolfd", "threads.json"), "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? [] : null;
  }
  try {
    const threads = (JSON.parse(raw) as { threads?: Array<{ closedReason?: string; archived?: boolean; workspace?: { path?: string } }> }).threads;
    if (!Array.isArray(threads)) return null;
    const paths = threads.filter((t) => t && !t.closedReason && !t.archived && typeof t.workspace?.path === "string").map((t) => t.workspace!.path!);
    // Sub-agent worktrees: <den>/wolfd/child-threads.json (threads[].child.workspace.path) and, until the migration has run or after a
    // rollback to an older wolfd, the old <den>/wolfd/subagents.json (children[].workspace.path). Every recorded child counts (a finished one's folder is gone or merged).
    for (const [file, key, pick] of [
      [
        "child-threads.json",
        "threads",
        (c: { summary?: { state?: unknown }; child?: { workspace?: { path?: string } } }) => (inUse(c?.summary?.state) ? c?.child?.workspace?.path : undefined),
      ],
      ["subagents.json", "children", (c: { state?: unknown; workspace?: { path?: string } }) => (inUse(c?.state) ? c?.workspace?.path : undefined)],
    ] as const) {
      let subRaw: string | undefined;
      try {
        subRaw = fs.readFileSync(path.join(den, "wolfd", file), "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") return null;
      }
      if (subRaw === undefined) continue;
      const rows = (JSON.parse(subRaw) as Record<string, unknown>)[key];
      if (!Array.isArray(rows)) return null;
      for (const c of rows) {
        const p = (pick as (c: unknown) => string | undefined)(c);
        if (typeof p === "string") paths.push(p);
      }
    }
    return paths;
  } catch {
    return null;
  }
}

/** Just before a move: the worktree is still clean, unlocked and not mid-operation, and the target is still free. Returns the reason to skip, or null. */
function recheck(r: TidyRow, repos: TidyRepo[], rows: TidyRow[]): string | null {
  try {
    const repo = repos.find((x) => x.worktrees.some((w) => w.path === r.from));
    const main = repo?.worktrees.find((w) => w.main);
    const mainNow = main ? (rows.find((x) => x.main && x.from === main.path && x.action === "move")?.to ?? main.path) : r.from;
    const w = listWorktrees(r.main ? r.from : mainNow).find((x) => x.path === r.from);
    if (!w) return "worktree not found";
    if (w.dirty) return "dirty";
    if (w.locked) return "locked";
    if (w.midOp) return "mid-rebase or merge";
    if (fs.existsSync(r.to)) return "target exists";
  } catch (e) {
    return `could not re-check (${(e as Error).message.split("\n")[0]})`;
  }
  return null;
}

export async function tidyCmd(d: TidyDeps): Promise<TidyRow[]> {
  if (!isDir(d.root)) throw new CliError("failed", `workspaces root ${d.root} does not exist`);
  const root = fs.realpathSync(d.root);
  const repos = discoverRepos(root);
  const rows = planTidy({ root, wolf: d.wolf, repos, running: d.running, exists: (p) => fs.existsSync(p) });
  d.out(renderPlan(rows));
  if (d.running === null) d.out("note: running threads could not be read, so every worktree is skipped (pass --assume-idle to override)");
  const dirs = planWorkspaceDirs({
    root,
    wolf: d.wolf,
    repos,
    rows,
    dirs: kids(root).map((p) => ({ path: p, children: kids(p) })),
    hasYaml: (f) => fs.existsSync(f),
  });
  const files = dirs.filter((x) => x.action === "write");
  const removals = dirs.filter((x) => x.action === "remove");
  if (d.apply && files.length) d.out("note: the workspace.yaml confirmation comes separately, after the moves");
  for (const f of files) d.out(`${d.apply ? "" : "would write "}${f.dir}/workspace.yaml:\n${f.yaml}`);
  for (const r of removals) d.out(`${d.apply ? "" : "would remove empty dir "}${r.dir}`);
  if (!d.apply) return rows;
  const moves = rows.filter((r) => r.action === "move");
  if (moves.length && !(await d.confirm(`Move ${moves.length} worktree(s)? `))) throw new CliError("failed", "not confirmed");
  for (const r of moves) {
    const why = recheck(r, repos, rows);
    if (why) {
      d.out(`skipped ${r.from}: ${why}`);
      r.action = "skip";
      r.reason = why;
      continue;
    }
    if (r.main) {
      const tmp = `${r.from}.tidy-tmp`;
      fs.renameSync(r.from, tmp);
      fs.mkdirSync(path.dirname(r.to), { recursive: true });
      fs.renameSync(tmp, r.to);
      git(r.to, ["worktree", "repair"]);
    } else {
      const main = repos.find((x) => x.worktrees.some((w) => w.path === r.from))!.worktrees.find((w) => w.main)!;
      const mainPath = rows.find((x) => x.main && x.from === main.path)?.to ?? main.path;
      fs.mkdirSync(path.dirname(r.to), { recursive: true });
      git(mainPath, ["worktree", "move", r.from, r.to]);
      git(mainPath, ["worktree", "repair"]);
    }
    d.out(`moved ${r.from} -> ${r.to}`);
  }
  for (const r of removals) {
    try {
      fs.rmdirSync(r.dir);
      d.out(`removed ${r.dir}`);
    } catch {
      d.out(`kept ${r.dir} (not empty)`);
    }
  }
  if (files.length && (await d.confirm(`Write ${files.length} workspace.yaml file(s)? `)))
    for (const f of files) fs.writeFileSync(path.join(f.dir, "workspace.yaml"), f.yaml!);
  return rows;
}
