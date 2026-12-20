/** What a child is told: its brief with the off-limits paths rewritten (its instructions are in @wolfpack/prompts). */
import { offLimitsRegex } from "@wolfpack/engine/tools/fence.js";

/** The brief with the off-limits paths (realpath, `~`, `$HOME` forms too) rewritten to the child's worktree, plus a note saying so. Unchanged when none occur. */
export function rewriteBrief(brief: string, offLimits: string[], to: string): string {
  const re = offLimitsRegex(offLimits, [to]);
  if (!re) return brief;
  const used = new Set<string>();
  const out = brief.replace(re, (m, pre: string, hit: string) => {
    used.add(hit);
    return `${pre}${to}${m.endsWith("/") ? "/" : ""}`;
  });
  if (used.size === 0) return brief;
  return `Note: Your working copy is ${to}. Paths in this brief already point there.\n\n${out}`;
}
