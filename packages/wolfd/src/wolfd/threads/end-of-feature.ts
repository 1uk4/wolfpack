/**
 * End of feature: when task_done ships the last open child task of a feature thread's bound feature, wolfd submits this
 * visible turn so the thread closes the feature out without the owner asking. The thread merges its own PR into the working branch with scripts/merge-green.mjs, never into stable; the owner merges releases.
 */
import type { ThreadAutonomy } from "@wolfpack/protocol";

/**
 * The structured line task_done (extensions/wolfpack-memory/unified-tasks.ts) writes directly after `Shipped: <id>` when
 * every other child of the shipped task's feature is done: `Feature-complete: <featureId>`. Only that position counts, so a
 * title or note that contains similar words never triggers it. ShipEvents (subagent-merge.ts) parses it.
 */
export const FEATURE_COMPLETE_AFTER_SHIPPED = /^Shipped: \S+\nFeature-complete: (\S+)$/m;

/** The one place a thread's merge target is decided: the `branch-base:` ref it was cut from, else the branch it was cut from (the home/working branch). */
export const mergeTarget = (t: { baseRef?: string | undefined; workspaceBase?: string | undefined }): string | undefined =>
  // workspaceBase is `origin/<ref>` when branch-base was used, else the local branch name.
  (t.baseRef ?? t.workspaceBase)?.replace(/^origin\//, "");

/** Only a hands-off thread merges its own PR (on green CI); ask and auto-ship threads open it, report the URL and leave the merge to the owner. */
export const selfMerges = (autonomy: ThreadAutonomy): boolean => autonomy === "hands-off";

/** The turn text. `base` is the PR base (the thread's `branch-base` ref, else the home branch); `branch` its own branch. */
export const endOfFeatureText = (featureId: string, base: string, branch: string, autonomy: ThreadAutonomy = "hands-off"): string =>
  selfMerges(autonomy) ? selfMergeText(featureId, base, branch) : ownerMergeText(featureId, base, branch);

const ownerMergeText = (featureId: string, base: string, branch: string): string =>
  `Every task of ${featureId} has shipped. Close the feature out now:\n` +
  `1. Push this branch to origin: ${branch}.\n` +
  `2. Open a pull request: gh pr create --base ${base} --head ${branch} (title and body from the feature's Record). If a PR is already open for ${branch}, reuse it (gh pr view ${branch}) instead of opening another.\n` +
  `3. Spawn ONE reviewer subagent on the PR diff and act on what it finds. Do NOT merge the PR: the owner merges it.\n` +
  `4. task_note on ${featureId} the PR URL and the branch ${branch}.\n` +
  `5. Call report_home with the PR URL: \"PR #<n> into ${base} is ready for you to merge\".\n` +
  `6. Then call task_graduate(${featureId}) once; its card asks the owner to graduate when the PR is merged. Do not call it again unless asked. If the owner cancels or says no, the feature stays open and you keep working here.\n` +
  `If any step fails (gh missing, not signed in, push rejected, PR already exists in a way you cannot reuse), call report_home with the error and stop. Never merge the PR yourself and never force-push.`;

const selfMergeText = (featureId: string, base: string, branch: string): string =>
  `Every task of ${featureId} has shipped. Close the feature out now:\n` +
  `1. Push this branch: git push -u origin ${branch}.\n` +
  `2. Open a pull request: gh pr create --base ${base} --head ${branch} (title and body from the feature's Record). If a PR is already open for ${branch}, reuse it (gh pr view ${branch}) instead of opening another.\n` +
  `3. Spawn ONE reviewer subagent on the PR diff and act on what it finds. Then merge the PR into ${base}: node scripts/merge-green.mjs <PR number> --expect-base ${base} (it prints the target, waits for CI and refuses on a red CI, a private term or a stable base).\n` +
  `4. task_note on ${featureId} the PR URL and the branch ${branch}.\n` +
  `5. Call report_home with the PR URL, naming the target explicitly: \"Merged #<n> into ${base}\".\n` +
  `6. Then call task_graduate(${featureId}) once; its card asks the owner to graduate when the PR is merged. Do not call it again unless asked. If the owner cancels or says no, the feature stays open and you keep working here.\n` +
  `If any step fails (gh missing, not signed in, push rejected, PR already exists in a way you cannot reuse), call report_home with the error and stop. Never merge into stable (the owner does) and never force-push.`;
