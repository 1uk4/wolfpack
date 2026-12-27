import { z } from "zod";
import { IsoSchema } from "../iso.js";

// ---- header git tree (workspace status) ---------------------------------------------------------------------------
export const WorkspaceDirtyFileSchema = z.object({
  path: z.string(),
  /** Two-character `git status --porcelain` code (" M", "??", "A " ...). */
  status: z.string(),
});
export const WorkspaceCommitSchema = z.object({ sha: z.string(), subject: z.string(), at: IsoSchema });
export const WorkspaceChildSchema = z.object({ threadId: z.string(), name: z.string(), branch: z.string(), path: z.string() });
/** The live git state behind the header popover: read-only, a few seconds old at most. */
export const WorkspaceStatusSchema = z.object({
  branch: z.string(),
  /** Commits ahead of / behind the base branch (0 / 0 without a base). */
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
  dirty: z.array(WorkspaceDirtyFileSchema),
  /** The last 5 commits, newest first. */
  commits: z.array(WorkspaceCommitSchema),
  /** Worktrees of this thread's running subagents. */
  children: z.array(WorkspaceChildSchema),
});
export type WorkspaceStatus = z.infer<typeof WorkspaceStatusSchema>;
/**
 * The lean git row of the thread page (GET /v1/threads/:id/git): a thread with no git workspace answers `{worktree: null}`;
 * otherwise its branch, the base it was cut from (absent on the main checkout), commits ahead of / behind that base,
 * whether the tree is dirty with the count of changed files, and the last commit (null on an unborn branch).
 */
export const ThreadGitSchema = z.union([
  z.object({ worktree: z.null() }).strict(),
  z
    .object({
      branch: z.string(),
      base: z.string().optional(),
      ahead: z.number().int().nonnegative(),
      behind: z.number().int().nonnegative(),
      dirty: z.boolean(),
      changed: z.number().int().nonnegative(),
      head: z.object({ sha: z.string(), subject: z.string() }).strict().nullable(),
    })
    .strict(),
]);
export type ThreadGit = z.infer<typeof ThreadGitSchema>;
/**
 * A thread's usage totals from the ledger (GET /v1/threads/:id/cost): tokens, model calls and USD (notional on a subscription;
 * `usd` is null when no call carried a cost). `partial` is true when the ledger was too large to read whole and older rows are
 * left out. `since` is the earliest counted call (absent with no calls).
 */
export const ThreadCostSchema = z
  .object({
    input: z.number().nonnegative(),
    output: z.number().nonnegative(),
    cacheRead: z.number().nonnegative(),
    cacheWrite: z.number().nonnegative(),
    calls: z.number().int().nonnegative(),
    usd: z.number().nullable(),
    /** `usd` split by billing (absent from older wolves): real API spend, subscription estimate, other providers. Never sum them. */
    apiUsd: z.number().nonnegative().optional(),
    notionalUsd: z.number().nonnegative().optional(),
    otherUsd: z.number().nonnegative().optional(),
    partial: z.boolean(),
    since: IsoSchema.optional(),
  })
  .strict();
export type ThreadCost = z.infer<typeof ThreadCostSchema>;
// ---- /header git tree ---------------------------------------------------------------------------------------------

// --------------------------------------------------------------- events

/** Per-thread monotonic positive integer, minted by the serving process (the engine has none). */
