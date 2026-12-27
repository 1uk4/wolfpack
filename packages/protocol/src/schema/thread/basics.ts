import { z } from "zod";
import { ThreadColorReadSchema } from "./settings.js";

// ------------------------------------------------------------ resources

export const WolfStatusSchema = z.enum(["online", "offline", "busy"]);
export const WolfSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  host: z.string(),
  status: WolfStatusSchema,
  /** Additive: this wolf is the pack's librarian (serves the KB). Absent = false / not known (offline, older server). */
  librarian: z.boolean().optional(),
  /** Additive: this wolf has KB roots and serves the read-only graph and entry routes (a mirror when it is not the librarian). Absent = false. */
  kbReadable: z.boolean().optional(),
  /** Additive: the wolf's chosen color (a THREAD_COLOR_KEYS key, wolf.yaml `color`). Absent = automatic. */
  color: z.lazy(() => ThreadColorReadSchema),
});
export type WolfSummary = z.infer<typeof WolfSummarySchema>;

export const ThreadKindSchema = z.enum(["home", "feature", "subagent", "process", "loop"]);
/** `needs-you`: no turn is running and at least one card waits for the operator's answer. */
export const ThreadStatusSchema = z.enum(["idle", "busy", "needs-you"]);
export type ThreadStatus = z.infer<typeof ThreadStatusSchema>;
/**
 * A subagent's lifecycle: `queued` (waiting for a slot), `running` (a turn is in flight), `waiting` (it asked its parent
 * a question and waits for the answer), `done`, `failed` (its turn ended in an error), `stopped` (cancelled).
 */
export const SubagentStateSchema = z.enum(["queued", "running", "waiting", "done", "failed", "stopped"]);
export type SubagentState = z.infer<typeof SubagentStateSchema>;
// ---- header git tree (workspace) ----------------------------------------------------------------------------------
/** Where a thread works: the repo, the branch it is on, what that branch was cut from, and whether it is a linked worktree. */
export const ThreadWorkspaceSchema = z.object({
  /** Repository name (the main checkout's directory name). */
  repo: z.string(),
  /** Git toplevel of the checkout the thread works in. */
  toplevel: z.string(),
  /** The branch this one was cut from (feature: recorded at creation, else the main checkout's branch; subagent: the feature branch). Absent for home. */
  base: z.string().optional(),
  /** Current branch ("HEAD" when detached). */
  branch: z.string(),
  path: z.string(),
  /** True when `path` is a linked worktree, not the repo's main checkout. */
  isWorktree: z.boolean(),
});
export type ThreadWorkspace = z.infer<typeof ThreadWorkspaceSchema>;
// ---- /header git tree ---------------------------------------------------------------------------------------------
