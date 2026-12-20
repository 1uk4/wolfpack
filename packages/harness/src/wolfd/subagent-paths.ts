/** Filesystem lookups of the sub-agent manager: git checkout detection, realpaths and sibling worktrees. */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** Is `dir` inside a git checkout? Looks for a `.git` entry upward, so a non-git cwd never runs git. */
export function insideGit(dir: string): boolean {
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return true;
    if (dirname(d) === d) return false;
  }
}

export function realpathOr(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    return resolve(p);
  }
}

/** Other git worktrees of the same repo in the worktree's parent folder (a `cd` there would escape the fence). */
export function siblingWorktrees(own: string, mainDir: string): string[] {
  const parent = dirname(own);
  try {
    return readdirSync(parent)
      .map((n) => join(parent, n))
      .filter((p) => {
        if (p === own) return false;
        try {
          const g = join(p, ".git");
          return statSync(g).isFile() && readFileSync(g, "utf8").includes(join(mainDir, ".git", "worktrees"));
        } catch {
          return false;
        }
      });
  } catch {
    return [];
  }
}
