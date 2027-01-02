import { ThreadContextSchema } from "../../schema/thread/settings.js";
import { ThreadCostSchema, ThreadCostSplitSchema, ThreadGitSchema } from "../../schema/thread/git-cost.js";
import type { V1ErrorCode } from "../errors.js";
import type { Def, V1HttpMethod, V1Route } from "../routes.js";

/** What a thread page shows about a thread besides its messages: context size, cost and git. */
export const threadFigureRoutes = (r: (method: V1HttpMethod, path: string, d?: Def) => V1Route, machineErrs: V1ErrorCode[]): V1Route[] => [
  r("GET", "/v1/threads/:id/context", {
    response: ThreadContextSchema,
    extra: machineErrs,
    note: "Context size against the model window, compaction thresholds and history.",
  }),
  r("GET", "/v1/threads/:id/cost", {
    response: ThreadCostSchema,
    extra: machineErrs,
    note: "The thread's token and cost totals from the usage ledger; `partial` is true when older ledger rows were left out. Refetch at turn end.",
  }),
  r("GET", "/v1/threads/:id/cost-split", {
    response: ThreadCostSplitSchema,
    extra: machineErrs,
    note: "The thread's cost with its helpers, by agent, task and day; 404 from a wolf that predates it. Refetch at turn end.",
  }),
  r("GET", "/v1/threads/:id/git", {
    response: ThreadGitSchema,
    extra: machineErrs,
    note: "The thread page git row: branch, base, ahead/behind, dirty and changed count, last commit; {worktree: null} for a thread with no git workspace. Refetch on thread-updated or turn end (there is no git event).",
  }),
];
