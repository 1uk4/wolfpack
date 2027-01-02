/**
 * Merge on ship (ticket 8): detecting the ship, and the words the parent is told. The git work is the workspaces
 * package's (mergeChild, abandonChild); the orchestration is the children supervisor's (children/children.ts).
 */
import type { ThreadEvent } from "@wolfpack/protocol";
import type { AbandonedCopy, Workspace } from "@wolfpack/workspaces";
import { workspace } from "../../adapters/workspace.js";
import type { ChildRecord } from "../store/subagent-store.js";
import { FEATURE_COMPLETE_AFTER_SHIPPED } from "../../threads/end-of-feature.js";

/**
 * Watches one thread's events for a successful task_done and returns the shipped work id. The memory extension's
 * result line `Shipped: <id>` (unified-tasks, the durable task_done) is the contract (its own spent-yes check reads it too); a declined, held or failed
 * ship never starts with it.
 */
export class ShipEvents {
  private readonly names = new Map<string, string>();
  see(ev: ThreadEvent): string | undefined {
    return this.seeShip(ev)?.id;
  }

  /** The shipped id, plus the feature id when the result also says the last task of that feature shipped (`Feature-complete: <id>` directly after a `Shipped:` line). */
  seeShip(ev: ThreadEvent): { id: string; lastOf?: string } | undefined {
    if (ev.type === "tool-start") {
      this.names.set(ev.callId, ev.name);
      return undefined;
    }
    if (ev.type !== "tool-end") return undefined;
    const name = this.names.get(ev.callId);
    this.names.delete(ev.callId);
    if (name !== "task_done" || ev.isError) return undefined;
    const id = /^Shipped: (\S+)/.exec(ev.result)?.[1];
    if (!id) return undefined;
    const lastOf = FEATURE_COMPLETE_AFTER_SHIPPED.exec(ev.result)?.[1];
    return { id, ...(lastOf ? { lastOf } : {}) };
  }
}

/** Fold failures and size prompts from mergeChild, as a trailing paragraph for the parent. */
const notesText = (notes?: string[]): string => (notes?.length ? `\n\n${notes.join("\n")}` : "");

export const mergedText = (ws: Workspace, feature: Workspace, commits: number, notes?: string[]): string =>
  `Merged ${ws.branch} into ${feature.branch} (${commits} commit${commits === 1 ? "" : "s"}); its worktree and branch are removed.${notesText(notes)}`;

export function goneText(rec: ChildRecord, ws: Workspace, problem: "is missing" | "can't be read"): string {
  const { shellQuote: q } = workspace();
  return (
    `Not merged: the worktree folder ${ws.path} ${problem}. Nothing was changed. Restore it with:\n` +
    `  git -C ${q(ws.repo.mainDir)} worktree add -f ${q(ws.path)} ${q(ws.branch)}\n` +
    `then call subagent_merge({ name: "${rec.name}", action: "retry" }).`
  );
}

export function copyText(ws: Workspace, copy: AbandonedCopy, name: string): string {
  const { shellQuote: q } = workspace();
  const unchecked = "The worktree folder was already gone. Unsaved files can't be checked.";
  if (!copy.ref) return `${unchecked} The branch was gone too: there was nothing to copy.`;
  const restore = `restore-${name}-${copy.ref.slice(copy.ref.lastIndexOf("/") + 1)}`;
  return [
    `A copy is kept for 30 days at ${copy.ref}. To get it back as a new branch:`,
    `  git -C ${q(ws.repo.mainDir)} branch ${q(restore)} ${q(copy.ref)}`,
    ...(copy.unsaved ? ["Unsaved files come back as a commit."] : []),
    ...(copy.otherTip ? ["HEAD and the branch differed: the commit's other parents hold the other tip."] : []),
    ...(copy.staged ? ["The staged version of files differed and is another parent of the commit."] : []),
    ...(copy.gone ? [unchecked] : []),
    "Ignored files are not in it.",
  ].join("\n");
}

export const usedYes = (branch: string): string => `Abandon of ${branch} acted on.`;

export function homeText(rec: ChildRecord, ws: Workspace): string {
  return (
    `Not merged: sub-agent "${rec.name}" worked on ${ws.branch}, cut from the home checkout, so there is no feature branch to merge it into. ` +
    `Its worktree is ${ws.path}. Merge it by hand when the owner is ready: git -C ${ws.repo.mainDir} merge ${ws.branch}; then remove it with subagent_stop({ name: "${rec.name}", abandon: true }) or git worktree remove ${ws.path} && git branch -d ${ws.branch}.`
  );
}

export function dirtyText(rec: ChildRecord, ws: Workspace, reason: string): string {
  return (
    `Not merged: ${reason}. Nothing was changed. Commit or stash the uncommitted work first (in the child worktree ${ws.path}, or in the feature worktree if that is the dirty one), ` +
    `then call subagent_merge({ name: "${rec.name}", action: "retry" }).`
  );
}

export function conflictText(rec: ChildRecord, ws: Workspace, feature: Workspace, files: string[], notes?: string[]): string {
  const title = `Merge conflict merging ${ws.branch} into ${feature.branch}: ${files.join(", ")}`;
  const options = [
    {
      label: "Resolve with a worker",
      value: "resolve",
      tradeoff: "A worker subagent rebases the branch onto the feature branch, resolves and commits; then it is merged again.",
    },
    { label: "I'll do it", value: "manual", tradeoff: "Leave the worktree and branch; you get the path and commands." },
    { label: "Abandon branch", value: "abandon", tradeoff: "Discard the worktree and branch." },
  ];
  return (
    `${title}. The merge stopped and both trees are clean.\n\n` +
    `Ask the user what to do with ONE ask call: a page titled "Merge conflict" with a single question (kind "single") whose \`ask\` is ${JSON.stringify(title)} and whose \`choices\` are ${JSON.stringify(options)} (each choice already carries its \`tradeoff\`). Then act on the answer:\n` +
    `- resolve: subagent_merge({ name: "${rec.name}", action: "resolve" })\n` +
    `- manual: subagent_merge({ name: "${rec.name}", action: "manual" }) and pass its steps on to the user\n` +
    `- abandon: subagent_merge({ name: "${rec.name}", action: "abandon" })` +
    notesText(notes)
  );
}

export function manualText(ws: Workspace, feature: Workspace): string {
  return (
    `Left as is: worktree ${ws.path} on ${ws.branch}. Tell the user to resolve it:\n` +
    `  cd ${ws.path}\n  git rebase ${feature.branch}   # fix the conflicts, git add, git rebase --continue\n` +
    `  git -C ${feature.path} merge --ff-only ${ws.branch}\n` +
    `Then ask you to clean up (subagent_stop with abandon: true), or call subagent_merge with action "retry" once the rebase is done.`
  );
}

export const conflictBrief = (ws: Workspace, feature: Workspace): string =>
  `Resolve a merge conflict. You are in the git worktree ${ws.path} on branch ${ws.branch}. Run \`git rebase ${feature.branch}\`, resolve every conflict keeping the intent of both sides, ` +
  `\`git add\` the files and \`git rebase --continue\` until the rebase is complete, and make sure the tree is clean and the tests you can run still pass. ` +
  `Do not switch branches, push, or touch other worktrees. Reply with what you resolved.`;
