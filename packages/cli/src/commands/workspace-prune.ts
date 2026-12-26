/** `workspace prune [--apply] [--yes]` (work-wolfpack-JqkTCRM): list, and with --apply remove, finished sub-agent worktrees that are clean and merged. Never forces. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isChildBranch, uncleanReason } from "@wolfpack/workspaces";
import { CliError } from "../cli/errors.js";

export interface PruneRow {
  path: string;
  branch: string;
  action: "remove" | "keep";
  reason: string;
  /** The repo's main checkout, where git commands for this row run. */
  main: string;
}

export interface PruneDeps {
  root: string;
  apply: boolean;
  /** Skip the confirmation question. */
  yes: boolean;
  /** Paths in use by open threads and by sub-agents that are still active; null = unknown (every worktree is kept). */
  running: string[] | null;
  confirm: (question: string) => Promise<boolean>;
  out: (s: string) => void;
}

const git = (cwd: string, args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const ok = (cwd: string, args: string[]): boolean => {
  try {
    git(cwd, args);
    return true;
  } catch {
    return false;
  }
};
const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};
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

/** Main checkouts (a `.git` directory) at depth 1 or 2 under root. */
function mainDirs(root: string): string[] {
  const out: string[] = [];
  for (const d1 of kids(root)) for (const d of isDir(path.join(d1, ".git")) ? [d1] : kids(d1).filter((k) => isDir(path.join(k, ".git")))) out.push(d);
  return out;
}

function rowsOf(main: string, running: string[] | null): PruneRow[] {
  const blocks = git(main, ["worktree", "list", "--porcelain"])
    .split("\n\n")
    .map((b) => b.split("\n"));
  const base = git(main, ["branch", "--show-current"]).trim();
  const gone = new Set(
    git(main, ["for-each-ref", "--format=%(refname:short) %(upstream:track)", "refs/heads"])
      .split("\n")
      .filter((l) => l.endsWith("[gone]"))
      .map((l) => l.split(" ")[0]),
  );
  const live = new Set(
    (running ?? []).map((p) => {
      try {
        return fs.realpathSync(p);
      } catch {
        return p;
      }
    }),
  );
  const rows: PruneRow[] = [];
  blocks.slice(1).forEach((lines) => {
    const raw = lines.find((l) => l.startsWith("worktree "))?.slice(9);
    if (!raw) return;
    const branch =
      lines
        .find((l) => l.startsWith("branch "))
        ?.slice(7)
        .replace(/^refs\/heads\//, "") ?? "";
    const wt = isDir(raw) ? fs.realpathSync(raw) : raw;
    const row = (action: PruneRow["action"], reason: string): number => rows.push({ path: wt, branch, action, reason, main });
    if (!isDir(raw)) return void row("keep", "folder is missing (run git worktree prune)");
    if (running === null) return void row("keep", "running threads could not be read");
    if (live.has(wt)) return void row("keep", "in use by a live thread or sub-agent");
    if (lines.some((l) => l.startsWith("locked"))) return void row("keep", "locked");
    if (!branch) return void row("keep", "detached HEAD");
    if (!isChildBranch(branch)) return void row("keep", "not a sub-agent child worktree");
    const unclean = uncleanReason(git(wt, ["status", "--porcelain", "--ignored"]));
    if (unclean) return void row("keep", unclean);
    if (!base) return void row("keep", "the base checkout has no branch");
    if (ok(main, ["merge-base", "--is-ancestor", branch, base])) return void row("remove", `merged into ${base}`);
    // The remote-tracking refs are as old as the last fetch: a branch deleted or rewritten on the remote since shows up as still there.
    let onRemote = false;
    try {
      onRemote = git(main, ["branch", "-r", "--contains", branch]).trim() !== "";
    } catch {
      /* unreadable: treated as not on a remote */
    }
    if (onRemote) return void row("remove", "commits on a remote branch");
    row("keep", gone.has(branch) ? "unmerged commits, upstream gone" : "unmerged commits");
  });
  return rows;
}

export async function pruneCmd(d: PruneDeps): Promise<PruneRow[]> {
  if (!isDir(d.root)) throw new CliError("failed", `workspaces root ${d.root} does not exist`);
  const rows = mainDirs(fs.realpathSync(d.root)).flatMap((m) => rowsOf(m, d.running));
  if (!rows.length) d.out("No worktrees found.");
  for (const r of rows) d.out(`${r.action}\t${r.path}\t${r.branch || "-"}\t(${r.reason})`);
  const removable = rows.filter((x) => x.action === "remove");
  if (!d.apply || !removable.length) return rows;
  if (!d.yes && !(await d.confirm(`Remove ${removable.length} worktree(s) and their branches? `))) throw new CliError("failed", "not confirmed");
  for (const r of removable) {
    try {
      git(r.main, ["worktree", "remove", r.path]);
    } catch (e) {
      r.action = "keep";
      r.reason = (e as Error).message.split("\n").find((l) => l.trim()) ?? "git refused";
      d.out(`kept ${r.path}: ${r.reason}`);
      continue;
    }
    try {
      git(r.main, ["branch", "-d", r.branch]);
      d.out(`removed ${r.path} and branch ${r.branch}`);
    } catch (e) {
      d.out(`worktree removed, branch kept: ${(e as Error).message.split("\n").find((l) => l.trim()) ?? "git branch -d refused"}`);
    }
  }
  return rows;
}
