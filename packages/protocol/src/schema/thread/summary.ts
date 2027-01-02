import { z } from "zod";
import { CardAnswersSchema, CardClosedSchema, CardSchema } from "../cards/card.js";
import { SubagentStateSchema, ThreadKindSchema, ThreadStatusSchema, ThreadWorkspaceSchema } from "./basics.js";
import { ThreadSettingsSchema } from "./settings.js";

export const ThreadSummarySchema = z.object({
  id: z.string(),
  wolf: z.string(),
  kind: ThreadKindSchema,
  title: z.string(),
  boundWorkItem: z.string().optional(),
  /** Additive: the thread that handed this feature thread off (the home thread id), when it was opened with a brief. */
  openerThreadId: z.string().optional(),
  /** Additive, create-thread response only: present when `firstPrompt` was submitted. A client of an older wolfd never sees it, so its absence means the brief was not taken. */
  handoff: z.object({ accepted: z.literal(true), notice: z.string().optional() }).optional(),
  /** Additive: true when the thread is read-only history (its feature graduated). Sends answer `thread_closed`. */
  closed: z.boolean().optional(),
  /** Additive: true when the owner archived the thread (hidden from the default list; list with `?archived=1`). Transcript and ledger still read. */
  archived: z.boolean().optional(),
  closedReason: z.string().optional(),
  /** Additive: absent on servers that predate cards (treat as idle/busy from `ThreadDetail.busy`). */
  status: ThreadStatusSchema.optional(),
  /** Additive: when the turn now running began; present only while a turn runs (steers do not reset it). */
  turnStartedAt: z.iso.datetime({ offset: true }).optional(),
  /** Additive: since when the context has been compacting; present only while it does. */
  compactingSince: z.iso.datetime({ offset: true }).optional(),
  /** Additive: when the running turn last had an event, sent once that is 10 minutes ago on the monotonic clock of wolfd. */
  quietSince: z.iso.datetime({ offset: true }).optional(),
  /** Additive: when the last turn ended in an error or was aborted as stalled (never by an owner stop); gone when a turn starts, and after a wolfd restart. */
  erroredAt: z.iso.datetime({ offset: true }).optional(),
  /** Additive: when the thread last started or finished a turn. Absent before its first turn, on subagent threads and on older servers. */
  lastActiveAt: z.iso.datetime({ offset: true }).optional(),
  /** Additive (header git tree): the thread's git workspace. Absent for a non-git thread, or an older server. */
  workspace: ThreadWorkspaceSchema.optional(),
  /** Name of the workspace (under the wolf's workspaces root) this thread belongs to; "*" for the home thread, which belongs to every workspace. */
  workspaceName: z.string().optional(),
  // --- feature progress: bound item (additive) ---
  /**
   * Additive: the work item the thread's conversation is bound to RIGHT NOW (the binding file: set by the bind route or
   * the agent's task_bind), present only when it differs from `boundWorkItem` (the feature a feature thread was opened
   * for).
   */
  boundItem: z.string().optional(),
  // --- end feature progress ---
  /** Additive (composer controls): the thread's model tier and auto-ship toggle. Absent on subagent threads and older servers (= defaults). */
  settings: ThreadSettingsSchema.optional(),
  /** Additive: the branch this feature thread merges its own PRs into (its `branch-base:` ref, else the branch it was cut from). Absent until the thread has a workspace. */
  mergeTarget: z.string().optional(),
});
export type ThreadSummary = z.infer<typeof ThreadSummarySchema>;

/**
 * A subagent is a child thread with its own summary type (ADR 0038): the shared summary plus what only a child has
 * (parent, agent profile, run state, queue place, timers, step, tokens, task). `GET /v1/threads/:id/children` and the
 * subagent events carry it; a home or feature summary never does. `parentThreadId` is required.
 */
export const SubagentSummarySchema = ThreadSummarySchema.extend({
  /** The thread that spawned this one. */
  parentThreadId: z.string(),
  /** The agent profile it runs. */
  agent: z.string().optional(),
  state: SubagentStateSchema.optional(),
  /** 1-based place in the queue while `state` is `queued`. */
  queuePosition: z.number().int().positive().optional(),
  startedAt: z.iso.datetime({ offset: true }).optional(),
  /** When the current run began (reset on every resume; equals `startedAt` until then). Optional: older servers do not send it. */
  runStartedAt: z.iso.datetime({ offset: true }).optional(),
  /** Set once the child is done, failed or stopped; cleared when it is resumed. */
  finishedAt: z.iso.datetime({ offset: true }).optional(),
  /** What it is doing now (the tool it last started), for the status strip. */
  step: z.string().optional(),
  /** Tokens used so far (input + output, all turns). */
  tokens: z.number().int().nonnegative().optional(),
  /** The work item (task) this child serves: named in its brief, else the one its parent is bound to. */
  taskId: z.string().optional(),
});
export type SubagentSummary = z.infer<typeof SubagentSummarySchema>;
/** A summary that may be a subagent's: the shared fields plus the child-only ones, all optional. For code that holds either kind (the runtime thread table, the console thread header). */
export const AnyThreadSummarySchema = SubagentSummarySchema.partial({ parentThreadId: true });
export type AnyThreadSummary = z.infer<typeof AnyThreadSummarySchema>;

/**
 * One tool call of an assistant message (history only; live turns carry tool-start/tool-end). Additive and optional
 * (no version bump). `args` and `result` are capped by the server (result ~4 KB, `resultTruncated` set when cut).
 */
export const ThreadToolCallSchema = z.object({
  callId: z.string(),
  name: z.string(),
  args: z.unknown(),
  /** Absent while the call has no result yet (running, or interrupted). */
  result: z.string().optional(),
  isError: z.boolean().optional(),
  resultTruncated: z.boolean().optional(),
  /** A card-raising call: the card it raised. */
  card: CardSchema.optional(),
  /** The operator's answer to that card (absent while it is pending). The `result` then carries the answer text. */
  answer: CardAnswersSchema.optional(),
  /**
   * The card closed without an answer (skipped by the operator, or superseded by a plain submit): no longer answerable.
   * Kept `true` for both so older clients still show it closed; `closed` tells the two apart.
   */
  dismissed: z.boolean().optional(),
  /** Additive: how the card closed. Absent while pending (and on servers that predate it: read `answer` / `dismissed`). */
  closed: CardClosedSchema.optional(),
  /** Additive: the wolf withdrew the questionnaire (`closed` reads `superseded`, so older clients cope). */
  withdrawn: z.boolean().optional(),
  /** Additive, paged (`ask`) cards: answers of the pages submitted so far, keyed by question id. Feeds the transcript record (`askRecord`). */
  pageAnswers: CardAnswersSchema.optional(),
  /** Additive, paged cards: how many pages were submitted so far. */
  pagesDone: z.number().int().min(0).optional(),
  /** Additive, paged cards: the owner's note that went with the submit (text, image ids). */
  note: z.object({ text: z.string().optional(), attachments: z.array(z.string()).optional() }).optional(),
  /** Length of the message's `text` when the call happened: interleaves tool rows with the merged text. */
  textOffset: z.number().int().nonnegative().optional(),
});
export type ThreadToolCall = z.infer<typeof ThreadToolCallSchema>;
