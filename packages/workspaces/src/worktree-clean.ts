/** Whether a worktree holds anything worth keeping, read from `git status --porcelain --ignored` (work-wolfpack-JqkTCRM). */

/** Ignored directories that are rebuilt from the repo: they never keep a worktree. */
const DISPOSABLE_DIRS = new Set(["node_modules", "dist", ".turbo", ".next", "coverage"]);

const disposable = (path: string): boolean =>
  path
    .split("/")
    .filter(Boolean)
    .some((seg, i, all) => DISPOSABLE_DIRS.has(seg) || (i === all.length - 1 && seg.endsWith(".tsbuildinfo")));

/**
 * Why a worktree must be kept, or undefined when it is clean. Tracked changes and untracked files count; so does any
 * ignored file that is not a disposable build dir (an ignored `.env` is work the repo cannot rebuild).
 */
export function uncleanReason(porcelainIgnored: string): string | undefined {
  const lines = porcelainIgnored.split("\n").filter((l) => l.trim() !== "");
  if (lines.some((l) => !l.startsWith("!! "))) return "uncommitted changes";
  const kept = lines.map((l) => l.slice(3).trim()).find((p) => !disposable(p));
  return kept === undefined ? undefined : `ignored file ${kept.replace(/\/$/, "")}`;
}
