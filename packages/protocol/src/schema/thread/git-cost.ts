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

/** Sums over a set of model calls. The three USD kinds are never summed; `otherUsd` also holds calls with no billing tag. `unpriced` calls have no known price: show "not counted", never $0. */
export const CostSumsSchema = z
  .object({
    calls: z.number().int().nonnegative(),
    input: z.number().nonnegative(),
    output: z.number().nonnegative(),
    cacheRead: z.number().nonnegative(),
    cacheWrite: z.number().nonnegative(),
    apiUsd: z.number().nonnegative(),
    notionalUsd: z.number().nonnegative(),
    otherUsd: z.number().nonnegative(),
    unpriced: z.number().int().nonnegative(),
  })
  .strict();
export type CostSums = z.infer<typeof CostSumsSchema>;
/**
 * A thread's cost with its helpers (GET /v1/threads/:id/cost-split). `total` = `own` + every `byAgent` row. Its own route because
 * `ThreadCostSchema` is strict: an older console would reject new fields there, and an older wolfd answers 404 here.
 */
export const ThreadCostSplitSchema = z
  .object({
    total: CostSumsSchema,
    own: CostSumsSchema,
    helperCount: z.number().int().nonnegative(),
    byAgent: z.array(z.object({ agent: z.string(), count: z.number().int().nonnegative(), sums: CostSumsSchema }).strict()),
    /** Helpers included; `taskId` null is the work between tasks. */
    byTask: z.array(z.object({ taskId: z.string().nullable(), sums: CostSumsSchema }).strict()),
    /** The owner's calendar date now, and the last 10 days with calls, newest first, helpers included. */
    today: z.string(),
    byDay: z.array(z.object({ day: z.string(), sums: CostSumsSchema }).strict()),
    /** The most expensive helpers, dearest first, at most 5. */
    topHelpers: z.array(
      z.object({ id: z.string(), name: z.string().optional(), agent: z.string(), taskId: z.string().optional(), sums: CostSumsSchema }).strict(),
    ),
    /** Home thread only: all feature threads with their helpers. Never part of `total`. */
    featureThreads: CostSumsSchema.optional(),
    partial: z.boolean(),
    since: IsoSchema.optional(),
  })
  .strict();
export type ThreadCostSplit = z.infer<typeof ThreadCostSplitSchema>;
// ---- /header git tree ---------------------------------------------------------------------------------------------

// --------------------------------------------------------------- events

/** Per-thread monotonic positive integer, minted by the serving process (the engine has none). */
