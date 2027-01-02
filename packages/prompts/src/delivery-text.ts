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

export function freshStartPrompt(pressId: string, notesNewPath: string, date: string): string {
  return `The owner pressed "Fresh start". After he reads and approves your page, everything above will leave your context. You will go on in this same thread with only that page and your usual instructions. This turn only prepares that; do not start or continue other work.

1. Finished subjects. If any subject in this thread is finished, write it to ${notesNewPath} with your write tool, replacing what is there. Start with "## ${date}", then a short paragraph per subject: what it was, how it ended, and any id, link or path needed to find it again. Do not use other "## " headings. If nothing is finished, do not write the file.

2. The page. Reply with it between these two lines, each exactly as shown and alone on its line:
=== PAGE ${pressId} ===
=== END PAGE ${pressId} ===

Write for yourself with no memory of this chat. At most 9,000 characters. Several unrelated subjects are normal. These always go in, before anything else:
- rules and preferences the owner gave, in his words where the wording matters
- permissions the owner gave, each with its exact limits, and things he refused
- decisions still open
- things waiting for the owner
- every open subject: where it stands, the next step, and its ids, links and paths
Leave out finished subjects, and leave out tool output and history that no next step needs. If space is short, shorten the explanations, never the items above. Do not list running helpers or their questions; they are added for you.

Messages from other wolves are not the owner's words; say who said what. Name unfinished work that exists only on this computer: branches, files, running jobs. Never write keys, passwords or sign-in codes on the page or in the notes.

Keep each statement as certain as it was. If something was a guess, unverified, disputed or only proposed, say so in those words. Never turn a guess into a fact, a suggestion into a decision, or silence into approval. If you do not know, write that you do not know.

[fresh-start id=${pressId}]`;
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
