/** Filesystem lookups of the sub-agent manager: git checkout detection, realpaths and sibling worktrees. */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { hub as hubPort } from "../../adapters/hub.js";

/** Host paths no worktree fence may touch: the installed runtime and the secrets in the pack config dir (the rest of it, e.g. config.yaml, stays readable). */
export function hostOffLimits(): string[] {
  const { packStateDir, wolvesDir } = hubPort();
  const pack = packStateDir();
  return [join(wolvesDir(), "runtime"), join(pack, ".env"), join(pack, "keys")];
}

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
function siblingWorktrees(own: string, mainDir: string): string[] {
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

/** Everything a worktree child's fence refuses: the repo's main checkout, the feature worktree (`extra`), sibling worktrees, and the host paths. Used at spawn and again on re-attach after a restart. */
export function childOffLimits(ws: { path: string; repo: { mainDir: string; toplevel: string } }, extra: string[] = []): string[] {
  return [
    ...new Set([ws.repo.mainDir, ws.repo.toplevel, ...extra, ...siblingWorktrees(ws.path, ws.repo.mainDir), ...hostOffLimits()].filter((p) => p !== ws.path)),
  ];
}
