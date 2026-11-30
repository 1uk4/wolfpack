/**
 * The pre-ship UI checklist task_done shows for console work. It adds text only and never blocks a ship.
 * The list itself lives in packages/agents/standards/verify-ui.md (section 7); the text here points to it.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export const SHIP_UI_CHECKLIST =
  "Pre-ship UI checklist (apps/console work): before you report done, state for each item in packages/agents/standards/verify-ui.md section 7 that you checked it, or why you skipped it.";

const git = async (cwd: string, args: string[]): Promise<string> => {
  try {
    return (await run("git", args, { cwd, encoding: "utf8", timeout: 3000 })).stdout;
  } catch {
    return "";
  }
};

/**
 * True when a task title names the console, or the thread's worktree changed apps/console against its base.
 *
 * Known limits (the text is advice, so both are acceptable):
 * - The title rule `\bconsole\b` also matches "web console" or "browser console" work that is not apps/console.
 * - The base is origin/wolf/<wolf> (else the local wolf/<wolf>). A stale origin ref can make unrelated, already
 *   merged console commits look like this thread's diff (false positive).
 * - A git failure or the 3 s timeout reads as "no console change" (false); the checklist is then simply not shown.
 * Git only runs when no title matched.
 */
export async function touchesConsole(cwd: string, wolfName: string, titles: string[]): Promise<boolean> {
  if (titles.some((t) => /\bconsole\b/i.test(t))) return true;
  for (const base of [`origin/wolf/${wolfName}`, `wolf/${wolfName}`]) {
    const mb = (await git(cwd, ["merge-base", "HEAD", base])).trim();
    if (!mb) continue;
    return (await git(cwd, ["diff", "--name-only", mb, "--", "apps/console"])).trim() !== "";
  }
  return false;
}
