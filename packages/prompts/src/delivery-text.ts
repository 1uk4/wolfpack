import type { AgentDefinition } from "@wolfpack/agents";

/** What `childInstructions` needs of a worktree: structurally the workspaces `Workspace` plus the off-limits paths. */
export interface ChildWorktree {
  ws: { path: string; branch: string; repo: { mainDir: string; toplevel: string } };
  offLimits: string[];
}

/** What `describeChange` reads of a task snapshot (wolfd's `TaskSnapshot` satisfies it). */
export interface TaskChangeView {
  stage: string;
  children?: { total: number; shipped: number; stages: string };
  record: string;
}

export function workspaceRulesSection(rules: string | null, workspace?: string): string {
  if (rules === null)
    return `# Workspace rules (set by the owner)\n\nThe rules of workspace ${workspace} could not be read: until they can, merging, releasing and pushing need the owner's word.`;
  return `# Workspace rules (set by the owner)\n\nWhere these differ from the repo's instructions or the standards, these rules win. Safety limits and tool permissions are unaffected.\n\n${rules.trim()}`;
}

/** The child's instructions: its profile's prompt, then what it needs to know about running under a parent. */
export function childInstructions(def: AgentDefinition, name: string, cwd: string, worktree?: ChildWorktree, rulesSection?: string): string {
  const off = worktree?.offLimits ?? [];
  const featurePath = off.find((p) => p !== worktree?.ws.repo.mainDir && p !== worktree?.ws.repo.toplevel);
  return [
    def.body ?? "",
    rulesSection ?? "",
    worktree
      ? `Your working copy is ${worktree.ws.path} on branch ${worktree.ws.branch}. Do all reads, edits, tests and commits there. The repository's main checkout at ${worktree.ws.repo.mainDir}${featurePath ? ` and the feature worktree at ${featurePath}` : ""} are off-limits; never edit or commit there. If your brief names a path in them, use the same path under ${worktree.ws.path} instead.`
      : "",
    `You are the sub-agent "${name}", spawned by another agent (your parent), not by the user. Your final message is delivered to your parent as your result, so make it complete and self-contained. If you are blocked and need a decision only your parent can give, call ask: your parent receives the question and replies, and you continue.`,
    `Your working directory is ${cwd}. Every tool starts there, so you don't need to cd. If any other text names a different working directory, this one is right.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The one-line notice for the change from `prev` to `next` ("" when nothing changed). */
export function describeChange(prev: TaskChangeView, next: TaskChangeView): string {
  const parts: string[] = [];
  if (prev.stage !== next.stage) parts.push(`stage ${prev.stage} → ${next.stage}`);
  if (next.children && prev.children && prev.children.stages !== next.children.stages) {
    const countsMoved = prev.children.shipped !== next.children.shipped || prev.children.total !== next.children.total;
    // Counts when they moved; otherwise a stage move of the bound item itself is already said above.
    if (countsMoved) parts.push(`${next.children.shipped}/${next.children.total} tasks shipped`);
    else if (prev.stage === next.stage) parts.push("feature tasks changed");
  }
  if (prev.record !== next.record) parts.push("Record updated");
  return parts.length ? `Task update: ${parts.join("; ")}` : "";
}
