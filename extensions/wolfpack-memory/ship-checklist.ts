/**
 * The pre-ship UI checklist task_done shows for console work (standard: packages/agents/standards/verify-ui.md,
 * "Pre-ship UI checklist"). It never blocks a ship: it is text in the reply.
 */
import { execFileSync } from "node:child_process";

export const SHIP_UI_CHECKLIST =
  "Pre-ship UI checklist (apps/console): in your report, say in one line each that you checked: " +
  "phone 390px (no sideways scroll, composer visible); light and dark; 44px tap targets; loading, empty and error states; " +
  "no stale state after an action; copy and icons (lucide-react only); sibling surfaces got the same fix. " +
  "Name any you skipped and why. Details: packages/agents/standards/verify-ui.md.";

const git = (cwd: string, args: string[]): string => {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
};

/**
 * True when the thread's worktree changed apps/console against its base (the wolf's home branch), committed or not.
 * A thread that ships by id from elsewhere has no such diff, so a title naming the console counts too.
 */
export function touchesConsole(cwd: string, wolfName: string, titles: string[]): boolean {
  if (titles.some((t) => /\bconsole\b/i.test(t))) return true;
  for (const base of [`origin/wolf/${wolfName}`, `wolf/${wolfName}`]) {
    const mb = git(cwd, ["merge-base", "HEAD", base]).trim();
    if (!mb) continue;
    return git(cwd, ["diff", "--name-only", mb, "--", "apps/console"]).trim() !== "";
  }
  return false;
}
