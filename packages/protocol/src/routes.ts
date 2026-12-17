import { z } from "zod";
import { ContributionBodySchema } from "./contribution.js";
import { ContributionCheckBodySchema, ContributionCheckResponseSchema, ContributionReceiptsResponseSchema } from "./contribution-receipt.js";
import { WorkspaceBranchesSchema, WorkspaceCreateBodySchema, WorkspaceDeleteResponseSchema, WorkspaceDocPutBodySchema, WorkspaceDocPutResponseSchema, WorkspaceDocRevisionsSchema, WorkspaceDocSchema, WorkspaceInstructionsManifestSchema, WorkspaceShapePutBodySchema, WorkspaceShapePutResponseSchema, WorkspaceSummarySchema, WorkspaceUpdateBodySchema, WorkspaceViewSchema } from "./v1/workspace.js";
import { ThreadChangesResponseSchema, ThreadChangeSetResponseSchema, WorkspaceBaseDiffResponseSchema, WorkspaceEventSchema, WorkspaceDiffResponseSchema, WorkspaceFileResponseSchema, WorkspaceListingResponseSchema, WorkspaceTreeResponseSchema, WorkspaceCleanupPlanBodySchema, WorkspaceCleanupPlanResponseSchema, WorkspaceCleanupApplyBodySchema, WorkspaceCleanupApplyResponseSchema, WorkspaceRebuildPlanBodySchema, WorkspaceRebuildPlanResponseSchema, WorkspaceRebuildBodySchema, WorkspaceRebuildStartResponseSchema, WorkspaceRebuildJobSchema, WorkspaceRebuildAbortResponseSchema } from "./workspace-api.js";
import { pageSchema } from "./v1/pagination.js";
import { PackGraphSchema } from "./graph.js";
import { KbSearchBodySchema, KbSearchResponseSchema } from "./kb-search.js";
import {
  AttachmentSchema,
  PutThreadFocusBodySchema,
  ThreadFocusSchema,
  ThreadPatchSchema,
  AnswerCardRequestSchema,
  SaveCardPageBodySchema,
  SubmitCardBodySchema,
  CardNoteBodySchema,
  BindCardTextBodySchema,
  ConsolidateAnswerSchema,
  CreateThreadBodyVariantsSchema,
  CreateThreadResponseSchema,
  ErrorEnvelopeSchema,
  KbEntryDetailSchema,
  KbGraphSchema,
  LedgerResponseSchema,
  MemoryEventSchema,
  WolfEventSchema,
  HubEventSchema,
  MemoryStatusSchema,
  MemoryTopicSchema,
  MemoryObservationsSchema,
  MemoryTreeSchema,
  MemoryTopicsSchema,
  KeepLocalBodySchema,
  KeepLocalResponseSchema,
  MemoryNodeObservationsSchema,
  PendingCardSchema,
  PromoteBodySchema,
  PromoteResponseSchema,
  SubmitAckSchema,
  SubmitRequestSchema,
  ThreadDetailSchema,
  ThreadContextSchema,
  CompactBodySchema,
  CompactAckSchema,
  RemoveThreadResponseSchema,
  ArchiveThreadResponseSchema,
  SessionSizesSchema,
  ThreadSettingsResponseSchema,
  ThreadEventSchema,
  ThreadSummarySchema,
  SubagentSummarySchema,
  AnyThreadSummarySchema,
  WolfSummarySchema,
  WorkspaceStatusSchema,
  ThreadGitSchema,
  ThreadCostSchema,
  WorkRecordResponseSchema,
  WorkListResponseSchema,
  GraduationConfirmBodySchema,
  GraduationPreviewBodySchema,
  GraduationStartSchema,
  GraduationJobSchema,
  GraduationObservationsSchema,
  GraduationStatusSchema,
  GraduationPreviewSchema,
  GraduationResultSchema,
  KbActivityResponseSchema,
} from "./schemas.js";
import { MemoryPlanSchema, MemorySettingsPatchSchema, MemorySettingsUpdateSchema, MemorySettingsViewSchema } from "./v1/memory.js";
import { ActivityHistoryPageSchema } from "./activity-record.js";
import { ActivityBatchSchema, ActivityIngestResponseSchema, ActivityStatsSchema, PresenceSnapshotSchema } from "./activity.js";
import { KbChangesResponseSchema, KbManifestResponseSchema, KbManifestDiffRequestSchema, KbManifestDiffResponseSchema } from "./kb-sync.js";

import * as R from "./registry.js";
import { HubSettingsSchema } from "./hub-settings.js";
import { KbDeleteRequestSchema, KbHistoryResponseSchema, KbManageResponseSchema, KbMoveRequestSchema, KbRestoreRequestSchema, KbRetireRequestSchema } from "./kb-manage.js";
import { KbCurationPlanSchema, KbSettingsPatchSchema, KbSettingsViewSchema } from "./kb-settings.js";
import { CommandRequestSchema, CommandResponseSchema } from "./command.js";
import { WolfGraduationPromoteBodySchema, WolfGraduationPromoteResponseSchema, WolfGraduationBusyBodySchema, WolfGraduationBusyResponseSchema, WolfFlushObservationsBodySchema, WolfFlushObservationsResponseSchema, FlushWorkObservationsResponseSchema, PostWorkObservationsBodySchema, PostWorkObservationsResponseSchema, WorkObservationsResponseSchema } from "./work-observations.js";
import { MachineKeyAckBodySchema } from "./inventory.js";
import { ModelCatalogSchema } from "./models.js";
import { NeedsYouSchema } from "./needs-you.js";
import { ConsolePresenceBodySchema, PackHealthSchema, PresenceResponseSchema } from "./presence.js";
import { UpdateNotesSchema, UpdatesViewSchema } from "./hub-updates.js";
import { PutWolfSettingsBodySchema, RestartResponseSchema, RevealBodySchema, RevealResponseSchema, WolfSettingsViewSchema } from "./wolf-settings.js";
import { PrefBodySchema, PrefResponseSchema } from "./prefs.js";
import { GraphPositionsAckSchema, GraphPositionsBodySchema, GraphPositionsResponseSchema } from "./graph-positions.js";
import { ListPromptsResponseSchema, PromptViewSchema, PutPromptBodySchema } from "./prompts.js";
import { DeviceListSchema, DevicePageSchema, GateTokenResponseSchema, IssueTokenRequestSchema, IssueTokenResponseSchema, MintPairingCodeRequestSchema, MintPairingCodeResponseSchema, PairRequestSchema, PairResponseSchema, RevokeDeviceResponseSchema } from "./pairing.js";
import { KbCommitListResponseSchema, KbCommitRequestSchema, KbCommitResponseSchema, KbSectionRemoveRequestSchema, KbSectionRemoveResponseSchema } from "./kb-commits.js";
import { MaintenanceKbRetireBodySchema, MaintenanceKbRetireResponseSchema, MaintenanceRebuildBodySchema, MaintenanceRebuildResponseSchema } from "./hub-maintenance.js";
import { RebuildApplyRequestSchema, RebuildApplyResponseSchema, RebuildListResponseSchema, RebuildPreviewRequestSchema, RebuildPreviewResponseSchema, RebuildRestoreRequestSchema, RebuildRestoreResponseSchema } from "./kb-rebuild.js";
import { ApprovalListResponseSchema, ApprovalResponseSchema, CreateApprovalRequestBodySchema, DirectGraduateBodySchema, DirectGraduateResponseSchema } from "./work-approvals.js";
import { UsagePageSchema, UsageStatsSchema, UsageSummaryAckSchema, UsageSummaryBodySchema } from "./v1/usage.js";
import { CreateWorkRequestSchema, CreateWorkResponseSchema, DeleteWorkResponseSchema, PatchWorkRequestSchema, RecordAppendBodySchema, RecordAppendResponseSchema, WorkItemResponseSchema } from "./work-writes.js";
import { BatchPatchRequestSchema, BatchPatchResponseSchema } from "./v1/batch.js";

export { ATTACHMENT_NAME_HEADER } from "./attachments.js";
/** Request header carrying the client's protocol version (single integer). */
export const PROTOCOL_VERSION_HEADER = "X-Protocol-Version";
/** SSE resume: standard header, or the `?from=` query fallback. */
export const LAST_EVENT_ID_HEADER = "Last-Event-ID";
/** Terminator frame payload (`data: [DONE]`) sent when a stream ends at turn-end. */
export const SSE_DONE = "[DONE]";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** Wire bodies: the path carries the identifier, so it is dropped from the body. */
export const SubmitBodySchema = SubmitRequestSchema.omit({ threadId: true });
export type SubmitBody = z.infer<typeof SubmitBodySchema>;
export const CreateThreadBodySchema = CreateThreadBodyVariantsSchema;
export type CreateThreadBody = z.infer<typeof CreateThreadBodySchema>;

export const AnswerCardBodySchema = AnswerCardRequestSchema.omit({ threadId: true, callId: true });
export type AnswerCardBody = z.infer<typeof AnswerCardBodySchema>;
export { SaveCardPageBodySchema, SubmitCardBodySchema, CardNoteBodySchema, BindCardTextBodySchema } from "./schemas.js";
export { PutThreadFocusBodySchema, ThreadPatchSchema } from "./schemas.js";
export const ListCardsResponseSchema = z.object({ cards: z.array(PendingCardSchema) });

/**
 * Hub contribution submission body: the contribution's fields (the kb `ContributionSchema`: from, denTopicId, change, contentHash,
 * prevHash, domainHint, summary, submitted, body, + optional provenance) as JSON. The protocol only requires an object; hubd validates
 * it against the kb schema and quarantines a non-conforming one.
 */
/** Optional body of hubHoldWork / hubUnholdWork: the wolf a worker token acts for (see the route docs). */
export const HoldWorkBodySchema = z.object({ wolf: z.string().optional() });
export const SubmitContributionBodySchema = ContributionBodySchema;
export const SubmitContributionResponseSchema = z.object({
  /** The stored file name, `<denTopicId>-<10 hex of contentHash>.md`. */
  id: z.string(),
  /** The submitting wolf's lane (`contributions/<wolf>/`). */
  wolf: z.string(),
  /** true: the same contribution (topic + content hash) was already stored; nothing was written. */
  duplicate: z.boolean(),
});

// The receipts and check schemas live in contribution-receipt.ts (F9b-4); the names stay exported from here.
export { ContributionReceiptsResponseSchema, ContributionCheckBodySchema, ContributionCheckResponseSchema };
export const KbMatchBodySchema = z.object({
  candidates: z.array(z.object({ title: z.string(), body: z.string(), domain: z.string().optional() })).min(1).max(50),
});
const KbMatchSchema = z.object({ domain: z.string(), id: z.string(), title: z.string(), score: z.number(), bodySimilarity: z.number() });
export const KbMatchResponseSchema = z.object({
  method: z.enum(["embeddings", "text"]),
  fallback: z.string().optional(),
  results: z.array(z.object({ title: z.string(), label: z.enum(["new", "update", "duplicate"]), matches: z.array(KbMatchSchema) })),
});

export const ListWolvesResponseSchema = z.object({ wolves: z.array(WolfSummarySchema), items: z.array(z.unknown()).optional(), next: z.string().nullable().optional() });
export const ListThreadsResponseSchema = z.object({
  threads: z.array(AnyThreadSummarySchema),
  /** Additive (hub cross-wolf list only): wolves whose threads are missing: host offline/asleep (from presence), or online but did not answer (`error`). */
  unavailable: z.array(z.object({ wolf: z.string(), presence: z.enum(["online", "asleep", "offline"]), error: z.string().optional() })).optional(),
});
export const ListChildrenResponseSchema = z.object({ threads: z.array(SubagentSummarySchema) });
export const AbortResponseSchema = z.object({ ok: z.literal(true) });

export interface RouteDef {
  readonly method: HttpMethod;
  /** Path pattern; `:name` segments are URL-encoded path params (thread ids contain `/`). */
  readonly path: string;
  /** `"hub"`: served by hubd (the pack authority), not by a wolf host. Absent = a wolf-host route. */
  readonly scope?: "hub";
  /** `true`: no `Authorization: Bearer` needed (hub pairing only; every other hub route requires a token). */
  readonly public?: true;
  /** JSON request body schema, if any. */
  readonly body?: z.ZodType;
  /** Success response: a JSON body schema, or an SSE stream of events. */
  readonly response:
    | { readonly kind: "json"; readonly schema: z.ZodType }
    | { readonly kind: "sse"; readonly event: z.ZodType }
    /** Raw bytes; `Content-Type` is the stored mime type. */
    | { readonly kind: "bytes" };
  /** Success status(es). */
  readonly status: readonly number[];
  /** Every non-2xx response is an ErrorEnvelope. */
  readonly error: z.ZodType;
}

const err = ErrorEnvelopeSchema;

export const ROUTES = {
  listWolves: { method: "GET", path: "/v1/wolves", response: { kind: "json", schema: ListWolvesResponseSchema }, status: [200], error: err },
  listThreads: { method: "GET", path: "/v1/threads", response: { kind: "json", schema: ListThreadsResponseSchema }, status: [200], error: err },
  /** Home-only and idempotent: 201 when created, 200 when the existing home thread is returned. */
  createThread: {
    method: "POST",
    path: "/v1/threads",
    body: CreateThreadBodySchema,
    response: { kind: "json", schema: CreateThreadResponseSchema },
    status: [200, 201],
    error: err,
  },
  /**
   * The subagent threads a thread spawned (any state), oldest first; empty for a thread that spawned none. 404
   * `not_found` for an unknown thread.
   */
  listChildren: { method: "GET", path: "/v1/threads/:id/children", response: { kind: "json", schema: ListChildrenResponseSchema }, status: [200], error: err },
  /**
   * A subagent thread's ledger: every message between its parent, the child and the operator (brief, steers, questions,
   * results), oldest first, each with sender, recipient and time. 404 `not_found` for an unknown thread or one that is
   * not a subagent.
   */
  getLedger: { method: "GET", path: "/v1/threads/:id/ledger", response: { kind: "json", schema: LedgerResponseSchema }, status: [200], error: err },
  // ---- header git tree ----
  /**
   * Live git state of a thread's workspace (branch, ahead/behind its base, dirty files, last 5 commits, running
   * subagents' worktrees). Read-only, cached a few seconds. 404 `not_found` for an unknown thread or one without a git workspace.
   */
  getWorkspaceStatus: { method: "GET", path: "/v1/threads/:id/workspace/status", response: { kind: "json", schema: WorkspaceStatusSchema }, status: [200], error: err },
  /**
   * The thread page's git row: branch, base, ahead/behind, dirty + changed count, last commit; `{worktree: null}` for a thread without a git workspace.
   * Read-only, async git under a timeout, cached a few seconds. 404 `not_found` for an unknown thread.
   */
  /** The workspace's branch tree (home, feature branches, task worktrees) with ahead/behind and merged state. 404 `not_found` for an unknown workspace or one without git status (folder). */
  /**
   * Workspace API (wolfd, read-only). Kept in this legacy table only because hubd dispatches and scopes by these names
   * (scope-policy); each has a real v1 route in v1/routes.ts. `root` must be a registered root, else 403 `forbidden`.
   */
  getWorkspaceTree: { method: "GET", path: "/v1/wolves/:name/workspace/tree", response: { kind: "json", schema: WorkspaceTreeResponseSchema }, status: [200], error: err },
  getThreadChanges: { method: "GET", path: "/v1/threads/:id/changes", response: { kind: "json", schema: ThreadChangesResponseSchema }, status: [200], error: err },
  getThreadChangeSet: { method: "GET", path: "/v1/threads/:id/changes/:setId", response: { kind: "json", schema: ThreadChangeSetResponseSchema }, status: [200], error: err },
  getWorkspaceDiff: { method: "GET", path: "/v1/wolves/:name/workspace/diff", response: { kind: "json", schema: WorkspaceDiffResponseSchema }, status: [200], error: err },
  getWorkspaceBaseDiff: { method: "GET", path: "/v1/wolves/:name/workspace/base-diff", response: { kind: "json", schema: WorkspaceBaseDiffResponseSchema }, status: [200], error: err },
  getWorkspaceListing: { method: "GET", path: "/v1/wolves/:name/workspace/listing", response: { kind: "json", schema: WorkspaceListingResponseSchema }, status: [200], error: err },
  getWorkspaceFile: { method: "GET", path: "/v1/wolves/:name/workspace/file", response: { kind: "json", schema: WorkspaceFileResponseSchema }, status: [200], error: err },
  /** Workspace ops (owner devices only; never a wolf token): cleanup plan/apply (single-use 60 s token) and manifest rebuild (plan shows what will run; start needs the plan's digest, 409 `digest_mismatch` otherwise). */
  workspaceCleanupPlan: { method: "POST", path: "/v1/wolves/:name/workspace/cleanup/plan", body: WorkspaceCleanupPlanBodySchema, response: { kind: "json", schema: WorkspaceCleanupPlanResponseSchema }, status: [200], error: err },
  workspaceCleanupApply: { method: "POST", path: "/v1/wolves/:name/workspace/cleanup/apply", body: WorkspaceCleanupApplyBodySchema, response: { kind: "json", schema: WorkspaceCleanupApplyResponseSchema }, status: [200], error: err },
  workspaceRebuildPlan: { method: "POST", path: "/v1/wolves/:name/workspace/rebuild/plan", body: WorkspaceRebuildPlanBodySchema, response: { kind: "json", schema: WorkspaceRebuildPlanResponseSchema }, status: [200], error: err },
  workspaceRebuildStart: { method: "POST", path: "/v1/wolves/:name/workspace/rebuild", body: WorkspaceRebuildBodySchema, response: { kind: "json", schema: WorkspaceRebuildStartResponseSchema }, status: [202], error: err },
  getWorkspaceRebuild: { method: "GET", path: "/v1/wolves/:name/workspace/rebuild/:jobId", response: { kind: "json", schema: WorkspaceRebuildJobSchema }, status: [200], error: err },
  abortWorkspaceRebuild: { method: "DELETE", path: "/v1/wolves/:name/workspace/rebuild/:jobId", response: { kind: "json", schema: WorkspaceRebuildAbortResponseSchema }, status: [200], error: err },
  streamWorkspaceEvents: { method: "GET", path: "/v1/wolves/:name/workspace/events", response: { kind: "sse", event: WorkspaceEventSchema }, status: [200], error: err },
  getWorkspaceBranches: { method: "GET", path: "/v1/workspaces/:id/branches", response: { kind: "json", schema: WorkspaceBranchesSchema }, status: [200], error: err },
  getThreadGit: { method: "GET", path: "/v1/threads/:id/git", response: { kind: "json", schema: ThreadGitSchema }, status: [200], error: err },
  /**
   * The thread's token and cost totals from the usage ledger, in memory on the wolf (O(1) read, seeded by one capped async scan).
   * `partial: true` when older ledger rows were left out. 404 `not_found` for an unknown thread.
   */
  getThreadCost: { method: "GET", path: "/v1/threads/:id/cost", response: { kind: "json", schema: ThreadCostSchema }, status: [200], error: err },
  // ---- /header git tree ----
  /**
   * Optional query `limit` (positive integer, at most 500; 0, fractions and non-numbers are 400 `invalid_request`, larger
   * values are clamped to 500) and `before` (a `cursor` from an earlier response; `before` without `limit` is 400). No
   * `limit` = the whole transcript (unchanged for old clients). `limit` alone = the newest page: the last `limit` messages,
   * widened back to include any message holding a pending card. `limit`+`before` = exactly the `limit` messages before
   * that message (unknown cursor = empty page). The response carries `hasMore` and `cursor`; only the page is serialised.
   */
  getThread: { method: "GET", path: "/v1/threads/:id", response: { kind: "json", schema: ThreadDetailSchema }, status: [200], error: err },
  submit: { method: "POST", path: "/v1/threads/:id/submit", body: SubmitBodySchema, response: { kind: "json", schema: SubmitAckSchema }, status: [200], error: err },
  /**
   * Upload one attachment to the thread's wolf. The body is the RAW BYTES (not JSON); `Content-Type` carries the mime
   * type and the optional `X-Attachment-Name` header the URL-encoded file name. Type-agnostic route; the wolf accepts
   * images only for now (png, jpeg, gif, webp, up to `ATTACHMENT_MAX_BYTES`, content sniffed) and answers anything else
   * 400 `invalid_request`. Returns the stored attachment; reference it from `submit`.
   */
  uploadAttachment: { method: "POST", path: "/v1/threads/:id/attachments", response: { kind: "json", schema: AttachmentSchema }, status: [201], error: err },
  /**
   * Fetch one uploaded attachment's raw bytes. `:attachmentId` must be an id returned by `uploadAttachment` for THIS
   * thread; anything else (malformed, traversal, another thread's) is 404 `not_found`. Answers with the stored mime
   * type as `Content-Type`, plus `X-Content-Type-Options: nosniff`.
   */
  getAttachment: { method: "GET", path: "/v1/threads/:id/attachments/:attachmentId", response: { kind: "bytes" }, status: [200], error: err },
  /**
   * Answer a pending card (`:callId` = the tool call that raised it). The answer resolves that call and, once no
   * sibling card of the turn is pending, starts the next turn: the ack is the next turn's SubmitAck, or disposition
   * `queued` while siblings wait (a held answer can be re-sent to change it). While a turn is running the answer is
   * steered into it like a chat message typed mid-turn: the ack is `steered` (the card is answered; the agent reads it at
   * the turn's next boundary or when it ends); it never fails as `busy`. A sibling card raised moments after this
   * answer, in the same round, is not waited for: its answer is delivered separately, each labelled with its card. A plain submit supersedes pending cards (they
   * become `dismissed`), and a server does so as soon as it accepts the message, even mid-turn (a card whose answer is
   * already being submitted stays answered). 404 `not_found` for an
   * unknown, superseded or already-answered card, 400 `invalid_request` when `answers` do not match the card's fields.
   * (Servers before this change answered 409 `busy` while a turn was running; clients treat that as a retryable error.)
   */
  answerCard: {
    method: "POST",
    path: "/v1/threads/:id/cards/:callId/answer",
    body: AnswerCardBodySchema,
    response: { kind: "json", schema: SubmitAckSchema },
    status: [200],
    error: err,
  },
  /**
   * Skip a pending card (`:callId` = the tool call that raised it) without answering. No body. The card closes as
   * `skipped` (`ThreadToolCall.closed`, `dismissed: true` for older clients), the agent is told, and the ack is as for
   * `answerCard` (the next turn's SubmitAck, or `queued` while a sibling card still waits: a skip counts as that
   * card's resolution), or `steered` while a turn is running. Same errors as `answerCard`: 404 `not_found` for an
   * unknown, superseded, skipped or answered card.
   */
  skipCard: {
    method: "POST",
    path: "/v1/threads/:id/cards/:callId/skip",
    response: { kind: "json", schema: SubmitAckSchema },
    status: [200],
    error: err,
  },
  /**
   * Read one pending card (the ask session): its pages, `pageIndex`/`reached`, the saved `pageAnswers`, bound-text `draft` and the owner's
   * `note`, all kept on wolfd, so a reload or another device reads the same session. 404 `not_found` for an unknown, closed or answered
   * card, 503 `machine_offline` when the wolf's machine is offline.
   */
  getCard: { method: "GET", path: "/v1/threads/:id/cards/:callId", response: { kind: "json", schema: PendingCardSchema }, status: [200], error: err },
  /**
   * Save one page of a paged (`ask`) card as a draft (Next / Back). Nothing reaches the agent. Body
   * `{answers, goto?, stepsKey?}`: the page's answers (shape-checked only: required answers are enforced at submit; a
   * `showIf`-hidden answer is dropped), `goto` the page now viewed (default min(page+1, last)), `stepsKey` the
   * `stepsKey` of the pages the client saw. Moving forward raises `PendingCard.reached`; it never goes down. Text
   * bound to the page's questions is folded into the saved answers. Answers `{accepted: true}`; `card-pending` then
   * carries the new `pageIndex`/`reached`/`pageAnswers`. 404 unknown/closed card, 400 not paged / page or goto out of
   * range / invalid answer, 409 a submit is in flight or `stepsKey` no longer matches (the pages were revised).
   */
  saveCardPage: {
    method: "PUT",
    path: "/v1/threads/:id/cards/:callId/pages/:page/draft",
    body: SaveCardPageBodySchema,
    response: { kind: "json", schema: z.object({ accepted: z.literal(true) }) },
    status: [200],
    error: err,
  },
  /**
   * Submit a paged card: ONE tool result with every page's saved answers (plus `answers`, the page on screen, when
   * given) and the note. Ack as `answerCard` (`started` | `steered`). Every page's required questions are checked:
   * a miss is one 400 naming them ("Q3 \"Name\", ..."). Body `{answers?, note?: {text?, attachments?}, stepsKey?}`
   * (`note` replaces the stored note when given). 404 unknown/closed card, 400 not paged / invalid, 409 a submit is
   * already in flight or `stepsKey` mismatch.
   */
  submitCard: {
    method: "POST",
    path: "/v1/threads/:id/cards/:callId/submit",
    body: SubmitCardBodySchema,
    response: { kind: "json", schema: SubmitAckSchema },
    status: [200],
    error: err,
  },
  /**
   * The owner's note on a paged card, stored on wolfd (shared by every client, survives a reload). Body
   * `{text?, attachments?: string[]}` (upload ids; counted with the images bound to questions against
   * ATTACHMENT_MAX_PER_SUBMIT, else 400; an id not an upload of this thread is 400); an empty note clears it.
   * Answers `{accepted: true}`; `card-pending` carries `note`. 404 unknown/closed card, 400 not paged, 409 submit in flight.
   */
  putCardNote: {
    method: "PUT",
    path: "/v1/threads/:id/cards/:callId/note",
    body: CardNoteBodySchema,
    response: { kind: "json", schema: z.object({ accepted: z.literal(true) }) },
    status: [200],
    error: err,
  },
  /**
   * "Answering Qn": hold typed text as the free-text / Other answer of question `:qid` of a paged
   * card (any page). Not a chat message: nothing is superseded and no turn starts. Answers `{accepted: true}`; the card's
   * `draft` (card-pending event) then shows it.
   * Body `{text?, attachments?: string[]}`: at least one is required (blank text with no attachments is 400).
   * Attachment ids come from `uploadAttachment` on this thread; an id that is not an upload of this thread is 400.
   * At most ATTACHMENT_MAX_PER_SUBMIT images across all drafts of the card (400 above that).
   * Draft per kind: free `{value: text, attachments?}`; single Other `{value: text, other: true, attachments?}`;
   * multi Other `{value: [text], other: [text], attachments?}`. With images only there is no text: free/single
   * `{value: "", attachments}`, multi `{value: [], attachments}` (no `other`, nothing counts toward `max`).
   * A later bind replaces the earlier draft of that question. Picking an option for the question when the page is
   * submitted keeps the draft's images. Direct answers to a page never carry attachments (400).
   * 400 for a slider/confirm question, one not on the card, or a single/multi with `noOther`; 404 for an
   * unknown card.
   */
  bindCardText: {
    method: "POST",
    path: "/v1/threads/:id/cards/:callId/questions/:qid/text",
    body: BindCardTextBodySchema,
    response: { kind: "json", schema: z.object({ accepted: z.literal(true) }) },
    status: [200],
    error: err,
  },
  /**
   * A diagram the wolf rendered (a diagram tool that persisted the PNG), by id: the value of a
   * card field's `diagram`. Use it as an `<img src>`. Served only from the wolf's own persisted viz directory; the id is
   * the file name `viz-<slug>-<ms>.png` and nothing else (a path, URL or `..` is 404 `not_found`, as is an unpublished
   * id). `Content-Type: image/png`, `X-Content-Type-Options: nosniff`.
   */
  getDiagram: { method: "GET", path: "/v1/threads/:id/diagrams/:diagramId", response: { kind: "bytes" }, status: [200], error: err },
  /**
   * The thread's composer settings: model tier (`main|smart|fast`) and auto-ship. `models` hints which model each tier
   * resolves to on this wolf. Defaults `{tier: "main", autoShip: false}`. 404 `not_found` for an unknown thread.
   */
  /**
   * The wolf's prompt registry, each with its effective text (`source` default|override), `etag` and `editable` flag. Overrides live in the
   * wolf's home (`agent/prompts/<id>.md`); an edit applies when the wolf's system prompt is next built (wolfd builds it at start-up).
   * 404 `not_found` for an unknown wolf or prompt.
   */
  listPrompts: { method: "GET", path: "/v1/wolves/:name/prompts", response: { kind: "json", schema: ListPromptsResponseSchema }, status: [200], error: err },
  getPrompt: { method: "GET", path: "/v1/wolves/:name/prompts/:id", response: { kind: "json", schema: PromptViewSchema }, status: [200], error: err },
  /**
   * Write the wolf's override (atomic). Header `If-Match: <etag>` is required (missing: 400 `invalid_request`): a stale etag is 409 `conflict`. 403 `forbidden` for a
   * prompt that is not wolf-editable, 413 `too_large` over 64 KB, 400 `invalid_request` for a bad body. Answers the new view.
   */
  putPrompt: { method: "PUT", path: "/v1/wolves/:name/prompts/:id", body: PutPromptBodySchema, response: { kind: "json", schema: PromptViewSchema }, status: [200], error: err },
  /** Remove the override (reset to the repo default); same required `If-Match` / 403 / 409 rules. Idempotent. Answers the default view. */
  resetPrompt: { method: "DELETE", path: "/v1/wolves/:name/prompts/:id", response: { kind: "json", schema: PromptViewSchema }, status: [200], error: err },
  /**
   * The wolf's settings: wolf.yaml as parsed now with secrets masked (`{set}`), the env var NAMES it reads (+ whether set), the editable keys,
   * `restartNeeded` and `restartable`. Never carries a secret value. 404 `not_found` for an unknown wolf.
   */
  getWolfSettings: { method: "GET", path: "/v1/wolves/:name/settings", response: { kind: "json", schema: WolfSettingsViewSchema }, status: [200], error: err },
  /**
   * Edit wolf.yaml (validated against the wolf.yaml schema, atomic). Body `{set: {"<dotted key>": value|null}}`; header `If-Match: <etag>` is required
   * (missing: 400 `invalid_request`; stale: 409 `conflict`). 400 `invalid_request` for an unknown/non-editable key or a value the schema refuses, 413 `too_large`.
   * Applies on restart: the answer has `restartNeeded: true`.
   */
  putWolfSettings: { method: "PUT", path: "/v1/wolves/:name/settings", body: PutWolfSettingsBodySchema, response: { kind: "json", schema: WolfSettingsViewSchema }, status: [200], error: err },
  /** Reveal ONE secret value (an env var listed in the view, or a wolf.yaml key the masked read masks). POST so it is never cached or logged as a read. 404 `not_found` for a name that is not listed. */
  revealWolfSetting: { method: "POST", path: "/v1/wolves/:name/settings/reveal", body: RevealBodySchema, response: { kind: "json", schema: RevealResponseSchema }, status: [200], error: err },
  /** Restart this wolfd (it exits and its supervisor starts it again). 409 `conflict` when nothing supervises it, 429 `rate_limited` (`details.retryAfterSeconds`, `Retry-After`) within the first 60s of the process. Answers before exiting. */
  restartWolf: { method: "POST", path: "/v1/wolves/:name/settings/restart", response: { kind: "json", schema: RestartResponseSchema }, status: [200], error: err },
  /**
   * Start the grilling -> spec -> tickets flow: the wolf resolves its own `new-work` prompt (its overrides of new-work, grilling, to-spec,
   * to-tickets) on its host and submits it, plus the optional idea, as the first message of its home thread. Answers the submit ack and
   * the thread id. 409 `busy` when the home thread is mid-turn.
   */
  getThreadSettings: { method: "GET", path: "/v1/threads/:id/settings", response: { kind: "json", schema: ThreadSettingsResponseSchema }, status: [200], error: err },
  /**
   * Change the thread: settings (`tier`, `autoShip`, `color` (a palette key; null = automatic)) and/or close (`closed: true`, a feature thread, soft and reversible: read-only history, sends answer `thread_closed`, `closedReason` "Closed by you", idempotent) / reopen (`closed: false`; 409 `thread_graduated` when its work item has graduated or is archived). The rest is kept. Persisted: survives a wolf restart.
   * A tier change applies from the next turn. Answers the thread summary (with its settings). The work item is never touched.
   * 400 `invalid_request` for a bad body, a subagent thread (its model comes from its profile) or close/reopen of a non-feature thread, 404 `not_found`.
   */
  patchThread: { method: "PATCH", path: "/v1/threads/:id", body: ThreadPatchSchema, response: { kind: "json", schema: ThreadSummarySchema }, status: [200], error: err },
  /** The thread's context size against its model window, thresholds and compaction history. Works for every thread kind. 404 `not_found`. */
  getThreadContext: { method: "GET", path: "/v1/threads/:id/context", response: { kind: "json", schema: ThreadContextSchema }, status: [200], error: err },
  /**
   * Compact the thread's context now (manual compaction; extension beforeCompact hooks run first). Allowed while a turn runs.
   * Answers once admitted; the wolf then announces `thread-updated` when the compaction starts and again when it finishes
   * (re-read the context route). Body `{instructions?}`. 400 `invalid_request`, 404 `not_found`.
   */
  compactThread: { method: "POST", path: "/v1/threads/:id/compact", body: CompactBodySchema, response: { kind: "json", schema: CompactAckSchema }, status: [200], error: err },
  /** Remove a closed feature thread: drops the saved thread and detaches it; the work item is untouched. 409 `thread_open` unless closed. 400 non-feature, 404. */
  removeThread: { method: "DELETE", path: "/v1/threads/:id", response: { kind: "json", schema: RemoveThreadResponseSchema }, status: [200], error: err },
  // --- thread focus: a workspace plus an optional work item (the only record of what a thread works on) ---
  /** The thread's focus (`{workspace, itemId}`, both null when it focuses nothing). 404 `not_found`. */
  getThreadFocus: { method: "GET", path: "/v1/threads/:id/focus", response: { kind: "json", schema: ThreadFocusSchema }, status: [200], error: err },
  /** Archive a feature thread: hidden from the default list (`GET /v1/threads?archived=1` includes it, flagged `archived`), transcript, show and ledger still read. Idempotent. 400 non-feature, 404. */
  archiveThread: { method: "POST", path: "/v1/threads/:id/archive", response: { kind: "json", schema: ArchiveThreadResponseSchema }, status: [200], error: err },
  /** Session size per thread type (home, feature, subagent) read from the wolf's session store; `process` threads have no bucket. Read-only. */
  getSessionSizes: { method: "GET", path: "/v1/wolves/:name/session-sizes", response: { kind: "json", schema: SessionSizesSchema }, status: [200], error: err },
  /**
   * Focus the thread on a work item (a task, issue or spike, the way the agent's `task_bind` does; the agent learns of it from its next prompt) and/or a workspace. A feature thread accepts the items of its own feature (or the feature itself) and never changes workspace.
   * Focus excludes nobody: another thread may focus the same item (exclusivity is `PUT /v1/work/:id/hold`). 400 `invalid_request` for an item that cannot be focused (a feature/initiative, archived, another feature's, malformed) or a feature thread's workspace change, 404 `not_found` for an unknown thread or item, 409 `thread_closed` on a closed (graduated) thread, 409 `memory_unavailable` when the wolf has no den or Work API, 502 `engine_error` when the Work API cannot be reached.
   */
  putThreadFocus: { method: "PUT", path: "/v1/threads/:id/focus", body: PutThreadFocusBodySchema, response: { kind: "json", schema: ThreadFocusSchema }, status: [200], error: err },
  /** Clear the focus (no workspace, no item). Idempotent. */
  deleteThreadFocus: { method: "DELETE", path: "/v1/threads/:id/focus", response: { kind: "json", schema: ThreadFocusSchema }, status: [200], error: err },
  // --- end thread focus ---
  /** Cards waiting for the operator across this wolf's threads (the needs-you list). */
  listCards: { method: "GET", path: "/v1/wolves/:name/cards", response: { kind: "json", schema: ListCardsResponseSchema }, status: [200], error: err },
  abort: { method: "POST", path: "/v1/threads/:id/abort", response: { kind: "json", schema: AbortResponseSchema }, status: [200], error: err },
  /** SSE: `id: <eventId>` + `data: <ThreadEvent json>`; ends with `data: [DONE]` at the first turn-end. */
  streamThread: { method: "GET", path: "/v1/threads/:id/stream", response: { kind: "sse", event: ThreadEventSchema }, status: [200], error: err },
  /**
   * SSE: wolf-scoped MemoryEvents, `data: <MemoryEvent json>` frames. Live only (no replay, no `id:`, no Last-Event-ID);
   * unlike a thread stream it never ends with `[DONE]`, it stays open until the client disconnects.
   */
  streamWolfEvents: { method: "GET", path: "/v1/wolves/:name/events", response: { kind: "sse", event: MemoryEventSchema }, status: [200], error: err },
  /**
   * SSE: wolf-scoped WolfEvents (`thread-status`, `card-pending`, `card-settled`, `resync`) with `id: <eventId>` per
   * frame. A fresh connection (no cursor) starts with a baseline: a `thread-status` per thread and a `card-pending`
   * per pending card. `Last-Event-ID` / `?from=` replays what was missed from a bounded buffer, or answers `resync`
   * (then the baseline) when the cursor is stale. Never ends with `[DONE]`: open until the client disconnects.
   */
  streamWolfActivity: { method: "GET", path: "/v1/wolves/:name/activity", response: { kind: "sse", event: WolfEventSchema }, status: [200], error: err },
  /**
   * Fold the observation pool into session topics as a background job: 202 `{jobId}` at once; the counts arrive as a
   * `consolidate_finished` MemoryEvent (and `lastConsolidate` in the memory status). Older wolfds answered 200 with
   * the counts. 409 `memory_unavailable` when memory is inert or not loaded; 409 `memory_busy` (retryable) while a
   * promote or consolidation runs.
   */
  /** F7-8: push this wolf's pooled observations tagged for `workId` to the hub (`POST /v1/work/:id/observations`). workerd calls it for the `observations.flush` link command; a hub that cannot be reached is 409 `memory_unavailable`. */
  flushWorkObservations: {
    method: "POST",
    path: "/v1/wolves/:name/work/observations/flush",
    body: WolfFlushObservationsBodySchema,
    response: { kind: "json", schema: WolfFlushObservationsResponseSchema },
    status: [200],
    error: err,
  },
  /** F7-9: is this wolf's live feature thread on `workId` busy (a turn or a running sub-agent)? workerd calls it for the `graduation.busy` link command. */
  graduationBusy: {
    method: "POST",
    path: "/v1/wolves/:name/work/graduation/busy",
    body: WolfGraduationBusyBodySchema,
    response: { kind: "json", schema: WolfGraduationBusyResponseSchema },
    status: [200],
    error: err,
  },
  /** F9d: promote this wolf's topics for a graduated item, once. workerd calls it for the `graduation.promote` link command (the deferred promote after an offline approval). */
  graduationPromote: {
    method: "POST",
    path: "/v1/wolves/:name/work/graduation/promote",
    body: WolfGraduationPromoteBodySchema,
    response: { kind: "json", schema: WolfGraduationPromoteResponseSchema },
    status: [200],
    error: err,
  },
  consolidateMemory: {
    method: "POST",
    path: "/v1/wolves/:name/memory/consolidate",
    response: { kind: "json", schema: ConsolidateAnswerSchema },
    status: [200, 202],
    error: err,
  },
  /**
   * Start promote as a background job: 202 `{jobId, status:"started"}` immediately; completion is reported as
   * `promote_finished` / `promote_failed` MemoryEvents with that jobId. While one runs: also 202, with
   * `{jobId: <running job>, status:"already_running"}` (nothing started). Failures are envelopes: 409
   * `memory_unavailable` (memory inert / not loaded) and 409 `promote_unavailable` (no KB roots).
   */
  promoteMemory: {
    method: "POST",
    path: "/v1/wolves/:name/memory/promote",
    body: PromoteBodySchema,
    response: { kind: "json", schema: PromoteResponseSchema },
    status: [202],
    error: err,
  },
  /**
   * Read-only memory status: state (live|sandbox|inert|off) with the reason, pool count/tokens against the
   * consolidate thresholds, session- and den-topic lists, last promote. Answers 200 even when memory is inert or off
   * (that is the state being reported). A wolf serves only its own den. `?thread=<id>` adds that thread's bound work
   * item (`bound`); an unknown thread is 404 `not_found`.
   */
  getMemoryStatus: { method: "GET", path: "/v1/wolves/:name/memory", response: { kind: "json", schema: MemoryStatusSchema }, status: [200], error: err },
  /** F9a: the six memory settings with value, default, source and live size; `If-Match` as for PUT settings. See ADR 0020. */
  getMemorySettings: { method: "GET", path: "/v1/wolves/:name/memory/settings", response: { kind: "json", schema: MemorySettingsViewSchema }, status: [200], error: err },
  /** F9a-5: what the next consolidation would send and cost (no model call, no writes). `limit` and `cursor` page `consolidate.topics.items`. See ADR 0022. */
  getMemoryPlan: { method: "GET", path: "/v1/wolves/:name/memory/plan", response: { kind: "json", schema: MemoryPlanSchema }, status: [200], error: err },
  patchMemorySettings: { method: "PATCH", path: "/v1/wolves/:name/memory/settings", body: MemorySettingsPatchSchema, response: { kind: "json", schema: MemorySettingsUpdateSchema }, status: [200], error: err },
  /**
   * Read one frame file: a self-contained HTML file the wolf wrote under its per-wolf frames directory (outside any git
   * checkout). `?path=<relative>` is relative to that directory. Raw bytes as `text/html; charset=utf-8`, with
   * `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. 400 `invalid_request` for a missing or absolute path,
   * a `..` segment, or an extension other than `.html`; 403 `forbidden` for a dotfile or dot-directory segment, a symlink
   * whose real path leaves the directory, or a non-regular file; 404 `not_found` when the file is missing; 413 `too_large`
   * over 2 MB.
   */
  getFrameFile: { method: "GET", path: "/v1/wolves/:name/frame-file", response: { kind: "bytes" }, status: [200, 304], error: err },
  /**
   * One den or session topic with its body. `?scope=den|session` picks the store (default: den, then session).
   * 400 `invalid_request` for a malformed id or scope, 404 `not_found` for an unknown topic,
   * 409 `memory_unavailable` when memory is inert or off.
   */
  getMemoryTopic: { method: "GET", path: "/v1/wolves/:name/memory/topics/:id", response: { kind: "json", schema: MemoryTopicSchema }, status: [200], error: err },
  /**
   * The wolf's current observation pool (what the status pool count counts), newest first, each with its `work` /
   * `feature` tags. `?limit=<n>` keeps the newest n (`total` is the whole pool). Persisted: survives a restart.
   * 400 `invalid_request` for a bad limit, 409 `memory_unavailable` when memory is inert or off.
   */
  getMemoryObservations: { method: "GET", path: "/v1/wolves/:name/memory/observations", response: { kind: "json", schema: MemoryObservationsSchema }, status: [200], error: err },
  /** Observation counts per feature → task (pending in the pool, archived in the last 7 days). 409 `memory_unavailable` when memory is inert or off. */
  getMemoryTree: { method: "GET", path: "/v1/wolves/:name/memory/tree", response: { kind: "json", schema: MemoryTreeSchema }, status: [200], error: err },
  /** Every session topic with size, sources, state and keep-local, plus the retired ones and the byte budget. 409 `memory_unavailable` when memory is inert or off. */
  getMemorySessionTopics: { method: "GET", path: "/v1/wolves/:name/memory/session-topics", response: { kind: "json", schema: MemoryTopicsSchema }, status: [200], error: err },
  /** The v1 paths of the two memory reads (work-wolfpack-SjKS2J2). The hub relays them to the wolf host at the legacy paths above (`getMemoryStatus`, `getMemorySessionTopics`). */
  hubMemoryStatus: { scope: "hub", method: "GET", path: "/v1/wolves/:name/memory/status", response: { kind: "json", schema: MemoryStatusSchema }, status: [200], error: err },
  hubMemoryTopics: { scope: "hub", method: "GET", path: "/v1/wolves/:name/memory/topics", response: { kind: "json", schema: MemoryTopicsSchema }, status: [200], error: err },
  /** Set or clear a session topic's `keep_local` flag (a keep-local topic is never auto-promoted). 404 `not_found` for an unknown topic. */
  putMemoryKeepLocal: { method: "PUT", path: "/v1/wolves/:name/memory/topics/:id/keep-local", body: KeepLocalBodySchema, response: { kind: "json", schema: KeepLocalResponseSchema }, status: [200], error: err },
  /** The observations behind one tree node (`:workId` a feature's own, a task, or `den`). `?limit=<n>` caps the archived list (default 100). */
  getMemoryNodeObservations: { method: "GET", path: "/v1/wolves/:name/memory/tree/:workId", response: { kind: "json", schema: MemoryNodeObservationsSchema }, status: [200], error: err },
  /**
   * A work item's page data (plan + Record + links), fetched through the wolf's Work API client. 404 `not_found` for an unknown item or wolf,
   * 409 `memory_unavailable` when the wolf has no Work API configured, 502 `engine_error` when it cannot be reached.
   */
  /**
   * The work items of one domain (`?domain=`, required), via the wolf's Work API client; graduated and archived ones only with `?graduated=true`.
   * 400 `invalid_request` for a missing domain or a bad flag, 404 `not_found` for an unknown wolf, 409 `memory_unavailable` when the wolf has no
   * Work API configured, 502 `engine_error` when it cannot be reached.
   */
  listWork: { method: "GET", path: "/v1/wolves/:name/work", response: { kind: "json", schema: WorkListResponseSchema }, status: [200], error: err },
  getWorkRecord: { method: "GET", path: "/v1/wolves/:name/work/:id/record", response: { kind: "json", schema: WorkRecordResponseSchema }, status: [200], error: err },
  /**
   * Hub-scoped work reads (served by hubd, the pack authority; no wolf in the path). Same response shapes as the wolf-scoped
   * `listWork` / `getWorkRecord`. `?domain=` and `?graduated=` behave as for `listWork`; a missing domain is 400 `invalid_request`,
   * an unknown item is 404 `not_found`. Wolves keep serving the wolf-scoped routes.
   */
  hubListWork: { scope: "hub", method: "GET", path: "/v1/work", response: { kind: "json", schema: WorkListResponseSchema }, status: [200], error: err },
  hubGetWorkRecord: { scope: "hub", method: "GET", path: "/v1/work/:id/record", response: { kind: "json", schema: WorkRecordResponseSchema }, status: [200], error: err },
  /**
   * Submit a wolf contribution to the hub (the hub-side librarian inbox). Body: the contribution fields as JSON. Needs a bearer token; the actor is the token's identity.
   * A wolf may only submit as itself (`from` must be the acting wolf; an operator token may submit for any wolf, a worker token for any active wolf on its host). 201 when stored,
   * 200 `duplicate: true` when the same topic + content hash is already stored (idempotent). 400 `invalid_request` for non-JSON or a contribution that fails the contribution schema (the latter is also quarantined under
   * `contributions/<wolf>/_bad/` with a `.reason.txt`). 403 `forbidden` when `from` is not the acting wolf: for a worker token, a wolf that is
   * not registered, not active or not on the token's host; for an operator token there is no such check.
   */
  submitContribution: { scope: "hub", method: "POST", path: "/v1/contributions", body: SubmitContributionBodySchema, response: { kind: "json", schema: SubmitContributionResponseSchema }, status: [200, 201], error: err },
  /** The v1 contribution list (work-wolfpack-SjKS2J2): the receipts as `{items: [{id, workspace?}], next}`, optionally for one `workspace`. */
  hubContributions: { scope: "hub", method: "GET", path: "/v1/contributions", response: { kind: "json", schema: z.object({ items: z.array(z.object({ id: z.string(), workspace: z.string().optional() }).strict()), next: z.string().nullable() }) }, status: [200], error: err },
  /**
   * Receipts for the calling wolf, typed and paged (decision 0082): `{curated, receipts, next?}`. `curated` is the old answer (every den topic id the curator handled, files in
   * `contributions/<wolf>/_processed/`), kept for readers that predate receipts. `receipts` is one page, in receipt-id order, one per contribution: workspace, decision
   * (create, merge, reject, parked), target entry or reason. Query `limit` (1..500, default 200) and `cursor` (the previous `next`) page it; 400 `invalid_request` for a bad value. Query `wolf` names the wolf:
   * a worker token defaults to its host's only active wolf (several = 400) and may name only an active wolf of its host (403 otherwise); an operator token must name it (400).
   */
  hubContributionReceipts: { scope: "hub", method: "GET", path: "/v1/contributions/receipts", response: { kind: "json", schema: ContributionReceiptsResponseSchema }, status: [200], error: err },
  /**
   * Which `{denTopicId, contentHash}` items the hub already holds for the wolf (pending or curated) with exactly that hash: `{unchanged: denTopicId[]}`.
   * An item without contentHash is never unchanged. Max 2000 items. Same wolf resolution as receipts (query `wolf`). 400 `invalid_request` for a bad body.
   */
  hubContributionCheck: { scope: "hub", method: "POST", path: "/v1/contributions/check", body: ContributionCheckBodySchema, response: { kind: "json", schema: ContributionCheckResponseSchema }, status: [200], error: err },
  /**
   * Match candidate entries against the hub KB for the release review. Body `{candidates: [{title, body, domain?}]}` (1..50). Per candidate: `label`
   * new | update | duplicate and up to 5 `matches` (domain, id, title, score 0-1, bodySimilarity 0-1). `method` says "embeddings" (Ollama) or "text"
   * (fallback, with `fallback` giving the reason; also "text" when the KB scope is empty). Operator/console/browser identities see every domain; worker tokens only see/match domains their host's wolves subscribe to. The candidate limit (1..50) is this schema's. 400 `invalid_request`; 403 for an unsubscribed `domain`.
   */
  /**
   * Search the hub KB: `{query, workspace?, limit?, includeRetired?}` (limit 1..50, default 5; `includeRetired` adds retired entries, whose hits carry `status: "retired"`) answers `{hits:[{id, workspace, title, summary, score}], source:"hub"}`
   * ranked by embedding similarity (Ollama or ONNX per hub config; lexical when no embedder answers). Same reach as kb/match: operator/console/browser see every workspace, a worker only the ones its host subscribes to; 403 for an unsubscribed `workspace`, 401 without a token, 400 `invalid_request`.
   */
  hubKbSearch: { scope: "hub", method: "POST", path: "/v1/kb/search", body: KbSearchBodySchema, response: { kind: "json", schema: KbSearchResponseSchema }, status: [200], error: err },
  hubKbMatch: { scope: "hub", method: "POST", path: "/v1/kb/match", body: KbMatchBodySchema, response: { kind: "json", schema: KbMatchResponseSchema }, status: [200], error: err },
  /**
   * Hub work WRITES (hubd is the only ledger writer). Every one requires a bearer token; the actor is the token's identity.
   * Errors: 400 `invalid_request` (bad body, placement/scope/cycle guard, unknown parent), 404 `not_found` (unknown item),
   * 409 `not_ready` (stage not advanceable), 403 `forbidden` (`body` / `assignee` PATCH by a non-operator).
   * `hubCreateWork`: create an item (a parentless task/issue/spike is filed in the domain Inbox). 201.
   * `hubPatchWork`: STRICT body (unknown key = `invalid_request`): one single-field op, or a batch `{ops:[...]}` (1..50 ops,
   * all-or-nothing: staged in a scratch copy, then appended to the ledger in one write; nothing is appended if any op fails).
   * Fields: stage, note, title, successCriteria, moveTo, link, unlink, standing, schedule, section ({name: "plan"|"notes",
   * text}; the generated Record/Log is rejected, as is text holding an H1/H2 outside a code fence or an unclosed fence, and a
   * body with two of the same heading); operator-only: body, assignee. Empty stage/note/title/assignee and `moveTo: ""` are
   * rejected; `moveTo: null` un-parents (hierarchy rules still apply); `successCriteria: ""` clears it.
   * A batch must be ALL ledger ops or ALL `body`/`section` ops: a mix is `invalid_request` ("section/body ops can't be combined
   * with ledger ops in one batch; send them separately"). A ledger batch copies the ledger and the domain's work/ dir under the
   * write queue; a content-only batch is one atomic .md write.
   * KNOWN GAP: `body` and `section` ops rewrite the .md only and append NO ledger event, so they do not bump `updated` and
   * emit no work.changed (follow-up; no new event type here).
   * `hubDeleteWork`: delete the item and its descendants; answers the deleted ids.
   * `hubGraduateWork`: mark the item graduated on the ledger (the agent route's behaviour; no distill step).
   */
  hubCreateWork: { scope: "hub", method: "POST", path: "/v1/work", body: CreateWorkRequestSchema, response: { kind: "json", schema: CreateWorkResponseSchema }, status: [201], error: err },
  hubPatchWork: { scope: "hub", method: "PATCH", path: "/v1/work/:id", body: PatchWorkRequestSchema, response: { kind: "json", schema: WorkItemResponseSchema }, status: [200], error: err },
  /**
   * `hubPatchWorkBatch` (F7-2): PATCH /v1/work, 1..50 ops on distinct items, each with its own `if_match` (an ETag, or `*`); all or nothing.
   * Every op is run against an in-memory fold and the ledger is appended once; a failing op appends nothing. A stale `if_match` is 409 `conflict`
   * (412 at F18) with `details {index, id, etag}` of the first failing op; an unknown item is 404 `not_found` with `details {index, id}`. Content ops
   * (`body`, `section`, `recordAppend`) cannot share a batch with ledger ops (400). Answers `{results: [{id, etag}]}` in request order.
   * `hubGetWork`: one item `{item, etag}`; the `ETag` header is the etag, and `If-None-Match` on it answers 304.
   * `hubRecordWork`: POST /v1/work/:id/record appends Record lines (see `RecordAppendBodySchema`); `added: 0` for a replay (no revision bump).
   * Every /v1/work write (create, PATCH, batch, record) honours `Idempotency-Key`: a resend gets the first answer, another body is 422.
   */
  hubPatchWorkBatch: { scope: "hub", method: "PATCH", path: "/v1/work", body: BatchPatchRequestSchema, response: { kind: "json", schema: BatchPatchResponseSchema }, status: [200], error: err },
  hubRecordWork: { scope: "hub", method: "POST", path: "/v1/work/:id/record", body: RecordAppendBodySchema, response: { kind: "json", schema: RecordAppendResponseSchema }, status: [200], error: err },
  hubDeleteWork: { scope: "hub", method: "DELETE", path: "/v1/work/:id", response: { kind: "json", schema: DeleteWorkResponseSchema }, status: [200], error: err },
  /**
   * `hubHoldWork` (PUT) is START (F7-5): ASSIGNEE-ONLY. It moves a unit from a ready-phase stage to an active-phase stage (placement and transition
   * rules of the workspace shape) and answers `{item, etag}`. It never sets an assignee or a holder (there is no holder). Already active: 200, nothing
   * written. Honours `If-Match` and `Idempotency-Key`; an outbox replay (Wolfpack-Replay) with a stale `If-Match` files a conflict card.
   * A caller that is not the assignee gets 403 `forbidden` with `details.code: "not_assignee"`, and (for a wolf) an assign request is filed for the
   * owner to decide, `details.requestId` names it (one pending request per item: a repeat names the same one). Not a startable kind: 400
   * `invalid_request`; not in the ready or active phase: 409 `not_ready`; unknown id 404. Optional JSON body `{ wolf?: string }` (worker tokens only):
   * the active wolf on the host that acts. `hubUnholdWork` (DELETE) is RELEASE: the same assignee check, writes nothing (nothing is held).
   */
  hubHoldWork: { scope: "hub", method: "PUT", path: "/v1/work/:id/hold", body: HoldWorkBodySchema, response: { kind: "json", schema: WorkItemResponseSchema }, status: [200], error: err },
  hubUnholdWork: { scope: "hub", method: "DELETE", path: "/v1/work/:id/hold", body: HoldWorkBodySchema, response: { kind: "json", schema: WorkItemResponseSchema }, status: [200], error: err },
  hubGraduateWork: { scope: "hub", method: "POST", path: "/v1/work/:id/graduate", response: { kind: "json", schema: WorkItemResponseSchema }, status: [200], error: err },
  /**
   * F7-8 observations. `hubPostWorkObservations`: the assignee wolf (or the operator) pushes tagged observations; an untagged one, or one tagged for another item, is 400 `invalid_request`
   * with `details.code: "untagged_observation"` and nothing is stored. The store is capped per item (oldest dropped). `hubGetWorkObservations`: what the hub holds. `hubFlushWorkObservations`:
   * owner only; sends `observations.flush` to the assignee's machine and waits up to 30 s; an offline or silent machine is a 200 with `warning` (and the last known pending count).
   */
  hubPostWorkObservations: { scope: "hub", method: "POST", path: "/v1/work/:id/observations", body: PostWorkObservationsBodySchema, response: { kind: "json", schema: PostWorkObservationsResponseSchema }, status: [200], error: err },
  hubGetWorkObservations: { scope: "hub", method: "GET", path: "/v1/work/:id/observations", response: { kind: "json", schema: WorkObservationsResponseSchema }, status: [200], error: err },
  hubFlushWorkObservations: { scope: "hub", method: "POST", path: "/v1/work/:id/observations/flush", response: { kind: "json", schema: FlushWorkObservationsResponseSchema }, status: [200], error: err },
  /**
   * F7-9 graduation job on the hub (decision 0069). `hubPreviewGraduation`: 202 `{jobId}`; the job (one at a time, on the curator's lane) distills the item on the hub's `graduation` model
   * and stores the preview with an expiry. 409 `assignee_busy` while the assignee's live thread on the item runs; 422 `not_ready`; body `{flush:true}` drains the assignee's pool first. Owner, or the assignee wolf.
   * The ready preview carries the tidied Record (`record` before/after) and `cost` (`tidyUsd`, `totalUsd`, `capUsd`, and `tokens` {tidy, total}: input plus output tokens; absent on older previews). The tidy has already run and been paid when the preview is shown.
   * `hubGraduationStatus`: the one status resource. `hubConfirmGraduation` `{token}`: an owner graduates now; the assignee wolf files the approval (or graduates when the workspace gate is `none`).
   * `hubGraduateWorkNow` (POST /graduation): owner only, confirms the stored preview without a token. `hubGraduationObservations`: what the hub's observation store holds for the item and its descendants.
   */
  hubPreviewGraduation: { scope: "hub", method: "POST", path: "/v1/work/:id/graduation/preview", body: GraduationPreviewBodySchema, response: { kind: "json", schema: GraduationStartSchema }, status: [202], error: err },
  hubGraduationStatus: { scope: "hub", method: "GET", path: "/v1/work/:id/graduation", response: { kind: "json", schema: GraduationStatusSchema }, status: [200], error: err },
  hubConfirmGraduation: { scope: "hub", method: "POST", path: "/v1/work/:id/graduation/confirm", body: GraduationConfirmBodySchema, response: { kind: "json", schema: GraduationStatusSchema }, status: [200], error: err },
  hubGraduateWorkNow: { scope: "hub", method: "POST", path: "/v1/work/:id/graduation", response: { kind: "json", schema: GraduationStatusSchema }, status: [200], error: err },
  hubGraduationObservations: { scope: "hub", method: "GET", path: "/v1/work/:id/graduation/observations", response: { kind: "json", schema: GraduationObservationsSchema }, status: [200], error: err },
  /**
   * Owner approvals (hubd): graduate, archive and reassign by an agent need the owner. A worker token files a request (POST) and may read one;
   * only a non-worker token lists, approves or rejects (worker: 403 `request_forbidden`). One pending request per item: a second POST is
   * 409 `request_pending` (`details.requestId`). Approve appends the audit line to the Record, runs the action (graduate sends the STORED
   * preview set), marks the request approved and emits `work-request-changed`; reject marks it rejected. No expiry.
   * `hubListApprovals`: `?status=pending|approved|rejected` (default pending), `?workId=`.
   */
  hubCreateApproval: { scope: "hub", method: "POST", path: "/v1/work/:id/requests", body: CreateApprovalRequestBodySchema, response: { kind: "json", schema: ApprovalResponseSchema }, status: [201], error: err },
  hubGraduateDirect: { scope: "hub", method: "POST", path: "/v1/work/:id/graduate-direct", body: DirectGraduateBodySchema, response: { kind: "json", schema: DirectGraduateResponseSchema }, status: [200], error: err },
  hubListApprovals: { scope: "hub", method: "GET", path: "/v1/work/requests", response: { kind: "json", schema: ApprovalListResponseSchema }, status: [200], error: err },
  hubGetApproval: { scope: "hub", method: "GET", path: "/v1/work/requests/:rid", response: { kind: "json", schema: ApprovalResponseSchema }, status: [200], error: err },
  hubApproveApproval: { scope: "hub", method: "POST", path: "/v1/work/requests/:rid/approve", response: { kind: "json", schema: ApprovalResponseSchema }, status: [200], error: err },
  hubRejectApproval: { scope: "hub", method: "POST", path: "/v1/work/requests/:rid/reject", response: { kind: "json", schema: ApprovalResponseSchema }, status: [200], error: err },
  // After the /v1/work/requests routes: matchRoute takes the first match and `:id` would swallow `requests`.
  hubGetWork: { scope: "hub", method: "GET", path: "/v1/work/:id", response: { kind: "json", schema: WorkItemResponseSchema }, status: [200, 304], error: err },
  /**
   * KB commit (hubd): a batch of create/update/delete changes to entries/*.md, _registry.md, _digest.json and INDEX.md of declared
   * domains, each with contentHash and prevHash. All-or-nothing under the KB writer lock: entry schema, declared domain (domains.yaml),
   * path confinement, and prevHash compare-and-set (409 `conflict`, `details.path`, on a stale write). Then it writes the files,
   * appends the KB ledger (ledger/events.jsonl) and emits `kb.changed` per domain. 400 `invalid_request`, 403 `forbidden` for a wolf
   * actor. Body cap 8 MiB. Actor: operator token over HTTP; the curator (system) uses the in-process hub.commitKb.
   */
  hubKbCommit: { scope: "hub", method: "POST", path: "/v1/kb/commits", body: KbCommitRequestSchema, response: { kind: "json", schema: KbCommitResponseSchema }, status: [200], error: err },
  /**
   * Remove one already-empty KB section from a running hub (operator token only; 403 for a worker). Body `{domain, sectionId, dryRun?}`.
   * Under the KB writer lock it appends `section_removed` (also for a parent the removal leaves empty) and rewrites _sections.json.
   * 404 `not_found` for an unknown section, 409 `conflict` when it still holds entries or child sections. `dryRun` reports `would_remove` and writes nothing.
   */
  hubKbRemoveSection: { scope: "hub", method: "POST", path: "/v1/kb/sections/remove", body: KbSectionRemoveRequestSchema, response: { kind: "json", schema: KbSectionRemoveResponseSchema }, status: [200], error: err },
  /**
   * KB sync: changes of one domain since revision N. Query `since` (integer >= 0, default 0), `epoch` (the epoch from the previous answer; REQUIRED when since > 0, a request without it is 400 `invalid_request`; may be omitted on the first call, since=0), `maxBytes` (page cap, default the KB commit body limit).
   * Answers `{status:"ok", domain, epoch, since, revision, truncated, files:[{path,contentHash,encoding:"utf8",content}], deletes:[{path}]}` (coalesced per path; `truncated` = ask again with since=revision), or `{status:"reset", reason}` with reason `below_floor` (the log no longer reaches `since`), `epoch_mismatch` or `ahead_of_hub`: fall back to the manifest diff.
   * Worker tokens may read only domains their host's wolves subscribe to (403 otherwise). 404 on a subscribed domain means "not scanned yet, retry shortly" (the hub creates a domain's revision log on its first scan or commit), NOT "deleted".
   */
  /**
   * KB activity from the hub curator's own ledger and receipts (no wolf relay): incoming contributions per wolf, the decision feed
   * (latest decision per contribution), recent entry changes per domain. Query `since` ("7d" | "30d" | "all" | ISO; default "30d"),
   * `before` (cursor), `limit` (1..200, default 50), `domain`. Console/browser tokens only.
   */
  hubKbActivity: { scope: "hub", method: "GET", path: "/v1/kb/activity", response: { kind: "json", schema: KbActivityResponseSchema }, status: [200], error: err },
  /**
   * KB section rebuild (operator token only; a worker or wolf token is 403). `preview` starts a background job (202 `{jobId}`) that plans the
   * domain (model calls happen here, no KB lock held) and writes a plan file; poll `plans` for the job and the plan. `apply` commits EXACTLY that
   * plan file under the hub's KB lock with the curator paused: no model call, hubd keeps answering. It refuses (409 `conflict`) if the domain's
   * entries changed since the plan or `expectFlags` differs from the plan's flags, backs the domain up first, and bumps the KB revision.
   * `restore` puts back the state before an apply (by its `stamp`). 404 for an unknown plan or stamp.
   */
  hubKbRebuildPreview: { scope: "hub", method: "POST", path: "/v1/admin/kb/rebuild/preview", body: RebuildPreviewRequestSchema, response: { kind: "json", schema: RebuildPreviewResponseSchema }, status: [202], error: err },
  hubKbRebuildApply: { scope: "hub", method: "POST", path: "/v1/admin/kb/rebuild/apply", body: RebuildApplyRequestSchema, response: { kind: "json", schema: RebuildApplyResponseSchema }, status: [200], error: err },
  hubKbRebuildRestore: { scope: "hub", method: "POST", path: "/v1/admin/kb/rebuild/restore", body: RebuildRestoreRequestSchema, response: { kind: "json", schema: RebuildRestoreResponseSchema }, status: [200], error: err },
  hubKbRebuildList: { scope: "hub", method: "GET", path: "/v1/admin/kb/rebuild/plans", response: { kind: "json", schema: RebuildListResponseSchema }, status: [200], error: err },
  /** Newest first, `{items, next}`; query limit, cursor, domain (hubd parses it with KbCommitListQuerySchema). */
  hubKbCommitList: { scope: "hub", method: "GET", path: "/v1/kb/commits", response: { kind: "json", schema: KbCommitListResponseSchema }, status: [200], error: err },
  hubKbChanges: { scope: "hub", method: "GET", path: "/v1/kb/domains/:domain/changes", response: { kind: "json", schema: KbChangesResponseSchema }, status: [200], error: err },
  /**
   * The pack (work-wolfpack-x05JWsM, F5-4; decisions/0015-pack-etag-and-cwd.md). GET answers `{revision, pack}` with `ETag: <epoch>.<revision>` (If-None-Match gives 304).
   * PUT replaces the pack (`{pack}`), PATCH applies an RFC 7396 merge patch (`{patch}`; `revision` is not patchable). Both need `If-Match` (428
   * `precondition_required` without it, 409 `conflict` with `details.etag` when stale) and bump the revision exactly once. The body is validated
   * as a whole (strict schema, no secret-looking keys) before anything is written. Console tokens write; worker and browser tokens get 403.
   */
  hubGetPack: { scope: "hub", method: "GET", path: "/v1/pack", response: { kind: "json", schema: z.object({ revision: z.number(), pack: z.record(z.string(), z.unknown()) }) }, status: [200, 304], error: err },
  hubPutPack: { scope: "hub", method: "PUT", path: "/v1/pack", body: z.object({ pack: z.record(z.string(), z.unknown()) }), response: { kind: "json", schema: z.object({ revision: z.number(), pack: z.record(z.string(), z.unknown()) }) }, status: [200], error: err },
  hubPatchPack: { scope: "hub", method: "PATCH", path: "/v1/pack", body: z.object({ patch: z.record(z.string(), z.unknown()) }), response: { kind: "json", schema: z.object({ revision: z.number(), pack: z.record(z.string(), z.unknown()) }) }, status: [200], error: err },
  /**
   * Machines and wolves of the pack (F5-4). Every write here is a pack write: one revision, `ETag` on the reply, `If-Match` required, POST /v1/wolves included (428/409 as for
   * /v1/pack), console token only. `hubListMachines`: the declared machines plus `link` (online|offline|unknown). `hubPatchMachine`: roles, channel, address,
   * notes (null deletes a key). `hubGetWolf` / `hubCreateWolf` / `hubPatchWolf` (merge patch; `status` goes through retire; a `cwd` or
   * `workspace` field is 400, it belongs in the machine's local.yaml) / `hubDeleteWolf` (409 unless retired and holding nothing) / `hubRetireWolf` (hands
   * the wolf's open items to `reassignTo`, default the reserved assignee `owner`, and sets retired in ONE revision; a failure leaves the wolf active; retiring a
   * retired wolf changes nothing). `GET /v1/wolves` (`listWolves`) is the one hub wolf list and `/v1/registry/wolves` reads the same pack state.
   */
  hubListMachines: { scope: "hub", method: "GET", path: "/v1/machines", response: { kind: "json", schema: z.object({ revision: z.number(), machines: z.array(z.record(z.string(), z.unknown())) }) }, status: [200], error: err },
  hubPatchMachine: { scope: "hub", method: "PATCH", path: "/v1/machines/:id", body: z.record(z.string(), z.unknown()), response: { kind: "json", schema: z.object({ revision: z.number(), machine: z.record(z.string(), z.unknown()) }) }, status: [200], error: err },
  hubGetWolf: { scope: "hub", method: "GET", path: "/v1/wolves/:name", response: { kind: "json", schema: z.object({ revision: z.number(), wolf: z.record(z.string(), z.unknown()) }) }, status: [200], error: err },
  hubCreateWolf: { scope: "hub", method: "POST", path: "/v1/wolves", body: z.record(z.string(), z.unknown()), response: { kind: "json", schema: z.object({ revision: z.number(), wolf: z.record(z.string(), z.unknown()) }) }, status: [201], error: err },
  hubPatchWolf: { scope: "hub", method: "PATCH", path: "/v1/wolves/:name", body: z.record(z.string(), z.unknown()), response: { kind: "json", schema: z.object({ revision: z.number(), wolf: z.record(z.string(), z.unknown()) }) }, status: [200], error: err },
  hubDeleteWolf: { scope: "hub", method: "DELETE", path: "/v1/wolves/:name", response: { kind: "json", schema: z.object({ revision: z.number(), deleted: z.string() }) }, status: [200], error: err },
  hubRetireWolf: { scope: "hub", method: "POST", path: "/v1/wolves/:name/retire", body: z.object({ reassignTo: z.string().optional() }), response: { kind: "json", schema: z.object({ revision: z.number(), wolf: z.record(z.string(), z.unknown()), reassigned: z.array(z.string()), released: z.array(z.string()) }) }, status: [200], error: err },
  /** Presence (work-wolfpack-DIN2Jsr): machines (link, last report, versions, services), wolves (state, threads with focus), consoles and hubd, from the one TTL store. Console/browser tokens only. Replaces GET /v1/inventory. */
  hubPresence: { scope: "hub", method: "GET", path: "/v1/presence", response: { kind: "json", schema: PresenceResponseSchema }, status: [200], error: err },
  /** Pack health (work-wolfpack-cHKagLW): the hub, every machine and every wolf graded ok/degraded/down from the presence store (no probes, in memory). Any paired scope may read it. */
  hubPackHealth: { scope: "hub", method: "GET", path: "/v1/pack/health", response: { kind: "json", schema: PackHealthSchema }, status: [200], error: err },
  /** Updates (decision 0071): the hub and each machine with what they run and the newer release. Any paired scope may read it. */
  hubUpdates: { scope: "hub", method: "GET", path: "/v1/updates", response: { kind: "json", schema: UpdatesViewSchema }, status: [200], error: err },
  /** Release notes of one release (`?component=&version=`), fetched by the hub with a cache and a timeout; an unreachable GitHub answers status unavailable. */
  hubUpdateNotes: { scope: "hub", method: "GET", path: "/v1/updates/notes", response: { kind: "json", schema: UpdateNotesSchema }, status: [200], error: err },
  /** A console's heartbeat `{machine, version?, channel?, uptimeS?, lagMs?}` (body <= 4 KB). The row is bound to the token that wrote it (403 for another token, 409 busy when the store is full). Replaces POST /v1/inventory/report. */
  hubPutConsolePresence: { scope: "hub", method: "PUT", path: "/v1/presence/consoles/:id", body: ConsolePresenceBodySchema, response: { kind: "json", schema: z.object({ ok: z.literal(true) }) }, status: [200], error: err },
  /** Model catalog (work-wolfpack-H1bKCYW): the models a wolf or the composer can pick, from the hub's built-in list. Any paired scope may read it. */
  /** Needs-you (decision 0072): pending cards, owner approvals and conflict cards in one list, fanned out on read. Owner sees all; others only what they can read. */
  hubNeedsYou: { scope: "hub", method: "GET", path: "/v1/needs-you", response: { kind: "json", schema: NeedsYouSchema }, status: [200], error: err },
  hubModels: { scope: "hub", method: "GET", path: "/v1/models", response: { kind: "json", schema: ModelCatalogSchema }, status: [200], error: err },
  /** Command channel (work-wolfpack-8jLJ4on): run one command on a connected machine and wait for its result. Console/browser tokens only. 200 = the machine answered (ok true/false), 409 = not sent (not_sent_offline / not_sent_unsupported), 504 = timeout (outcome unknown; never retry automatically). Nothing is stored; the body (key bytes) is never logged. */
  hubMachineCommand: { scope: "hub", method: "POST", path: "/v1/machines/:id/commands", body: CommandRequestSchema, response: { kind: "json", schema: CommandResponseSchema }, status: [200, 409, 504], error: err },
  /** Machine public keys (work-wolfpack-6EmU8pu): per host the hello pubkey, its fingerprint and the key-change flag. Console/browser tokens only. */
  hubMachineKeys: { scope: "hub", method: "GET", path: "/v1/machines/keys", response: { kind: "json", schema: z.object({ keys: z.record(z.string(), z.object({ pubkey: z.string(), fingerprint: z.string(), changed: z.boolean() })) }) }, status: [200], error: err },
  /** The v1 form of the machine key read (work-wolfpack-SjKS2J2): named key slots plus the public key to seal to. 404 `not_found` when the host never sent a key. Console/browser tokens only. */
  hubMachineKeysOf: { scope: "hub", method: "GET", path: "/v1/machines/:id/keys", response: { kind: "json", schema: z.object({ keys: z.array(z.object({ name: z.string(), set: z.boolean() })), machineKey: z.object({ publicKey: z.string(), fingerprint: z.string(), changed: z.boolean() }) }) }, status: [200], error: err },
  /** KB domains as v1 name refs (the registry's domains): `{items: [{id, name}], next: null}`, and one `{id, name}`. */
  hubKbDomains: { scope: "hub", method: "GET", path: "/v1/kb/domains", response: { kind: "json", schema: z.object({ items: z.array(z.object({ id: z.string(), name: z.string() })), next: z.null() }) }, status: [200], error: err },
  hubKbDomain: { scope: "hub", method: "GET", path: "/v1/kb/domains/:domain", response: { kind: "json", schema: z.object({ id: z.string(), name: z.string() }) }, status: [200], error: err },
  /** Accept a machine's changed key (clears the key-change flag). The body names the fingerprint being accepted: 409 when it is not the current one, 404 when the host never sent a key. */
  hubMachineKeyAck: { scope: "hub", method: "POST", path: "/v1/machines/:id/key/ack", body: MachineKeyAckBodySchema, response: { kind: "json", schema: z.object({ ok: z.literal(true) }) }, status: [200, 404, 409], error: err },
  hubGetMachine: { scope: "hub", method: "GET", path: "/v1/machines/:id", response: { kind: "json", schema: z.object({ revision: z.number(), etag: z.string(), machine: z.record(z.string(), z.unknown()) }) }, status: [200], error: err }, // declared AFTER /v1/machines/keys so the static route wins

  /**
   * The hub's settings (read-only): `prompts` (every engine prompt hubd's KB sweep uses, `{id, group, label, text}`, raw text), `config`
   * (hubd's effective config; credentials come back as `{set: true}`, never the value) and `version`. Console/browser tokens only (a worker token gets 403).
   */
  hubSettings: { scope: "hub", method: "GET", path: "/v1/settings", response: { kind: "json", schema: HubSettingsSchema }, status: [200], error: err },
  /** KB settings with live values and their defaults (design 09 §6). Console/browser tokens. */
  hubKbSettings: { scope: "hub", method: "GET", path: "/v1/kb/settings", response: { kind: "json", schema: KbSettingsViewSchema }, status: [200], error: err },
  /** Retire KB entries (owner management batch: preview, then confirm with the hashes). Owner device only (403 otherwise). */
  hubKbRetire: { scope: "hub", method: "POST", path: "/v1/kb/entries/retire", body: KbRetireRequestSchema, response: { kind: "json", schema: KbManageResponseSchema }, status: [200], error: err },
  /** Owner-only maintenance (decision 0003): the live-hub form of `wolfpack hub kb-retire` and `wolfpack hub rebuild`; a non-owner is 403. */
  hubMaintenanceKbRetire: { scope: "hub", method: "POST", path: "/v1/hub/maintenance/kb-retire", body: MaintenanceKbRetireBodySchema, response: { kind: "json", schema: MaintenanceKbRetireResponseSchema }, status: [200], error: err },
  hubMaintenanceRebuild: { scope: "hub", method: "POST", path: "/v1/hub/maintenance/rebuild", body: MaintenanceRebuildBodySchema, response: { kind: "json", schema: MaintenanceRebuildResponseSchema }, status: [200, 202], error: err },
  hubKbMove: { scope: "hub", method: "POST", path: "/v1/kb/entries/move", body: KbMoveRequestSchema, response: { kind: "json", schema: KbManageResponseSchema }, status: [200], error: err },
  hubKbDelete: { scope: "hub", method: "POST", path: "/v1/kb/entries/delete", body: KbDeleteRequestSchema, response: { kind: "json", schema: KbManageResponseSchema }, status: [200], error: err },
  hubKbRestore: { scope: "hub", method: "POST", path: "/v1/kb/entries/restore", body: KbRestoreRequestSchema, response: { kind: "json", schema: KbManageResponseSchema }, status: [200], error: err },
  /**
   * Workspaces (F6-4, F6-13; decision 0026). A workspace is a registry entry (label, description, color, KB folder) plus a hub-held shape. Reads: any paired token.
   * Writes (create, update, delete, shape push): owner device only. Create also writes the default shape and regenerates domains.yaml; delete is 409 while a wolf
   * subscribes and leaves the KB folder. A shape push is 409 `conflict` when stale, 400 when invalid. Shape changes emit `workspace.shape-changed`.
   */
  hubListWorkspaces: { scope: "hub", method: "GET", path: "/v1/workspaces", response: { kind: "json", schema: pageSchema(WorkspaceSummarySchema) }, status: [200], error: err },
  hubCreateWorkspace: { scope: "hub", method: "POST", path: "/v1/workspaces", body: WorkspaceCreateBodySchema, response: { kind: "json", schema: WorkspaceViewSchema }, status: [201], error: err },
  hubGetWorkspace: { scope: "hub", method: "GET", path: "/v1/workspaces/:id", response: { kind: "json", schema: WorkspaceViewSchema }, status: [200], error: err },
  hubPatchWorkspace: { scope: "hub", method: "PATCH", path: "/v1/workspaces/:id", body: WorkspaceUpdateBodySchema, response: { kind: "json", schema: WorkspaceViewSchema }, status: [200], error: err },
  hubDeleteWorkspace: { scope: "hub", method: "DELETE", path: "/v1/workspaces/:id", response: { kind: "json", schema: WorkspaceDeleteResponseSchema }, status: [200], error: err },
  hubPutWorkspaceShape: { scope: "hub", method: "PUT", path: "/v1/workspaces/:id/shape", body: WorkspaceShapePutBodySchema, response: { kind: "json", schema: WorkspaceShapePutResponseSchema }, status: [200], error: err },
  /** Workspace instructions and standards (0119): hub-held revisioned docs. `:name` is `instructions` or a lower-case standard name. Reads: paired tokens; PUT/DELETE owner only (DELETE takes `?basedOnRevision=N`, see V1_ROUTES). Stale base is 409 with the current revision; text over 64 KB is 400. */
  hubGetWorkspaceInstructions: { scope: "hub", method: "GET", path: "/v1/workspaces/:id/instructions", response: { kind: "json", schema: WorkspaceInstructionsManifestSchema }, status: [200], error: err },
  hubGetWorkspaceDoc: { scope: "hub", method: "GET", path: "/v1/workspaces/:id/instructions/:name", response: { kind: "json", schema: WorkspaceDocSchema }, status: [200], error: err },
  hubPutWorkspaceDoc: { scope: "hub", method: "PUT", path: "/v1/workspaces/:id/instructions/:name", body: WorkspaceDocPutBodySchema, response: { kind: "json", schema: WorkspaceDocPutResponseSchema }, status: [200], error: err },
  hubDeleteWorkspaceDoc: { scope: "hub", method: "DELETE", path: "/v1/workspaces/:id/instructions/:name", response: { kind: "json", schema: WorkspaceDocPutResponseSchema }, status: [200], error: err },
  hubListWorkspaceDocRevisions: { scope: "hub", method: "GET", path: "/v1/workspaces/:id/instructions/:name/revisions", response: { kind: "json", schema: WorkspaceDocRevisionsSchema }, status: [200], error: err },
  hubKbHistory: { scope: "hub", method: "GET", path: "/v1/kb/entries/:id/history", response: { kind: "json", schema: KbHistoryResponseSchema }, status: [200], error: err },
  /** Change KB settings (a partial). Owner device only (403 otherwise); 400 `invalid_request` when the result breaks low < nearMiss < high. */
  hubKbSettingsPatch: { scope: "hub", method: "PATCH", path: "/v1/kb/settings", body: KbSettingsPatchSchema, response: { kind: "json", schema: KbSettingsViewSchema }, status: [200], error: err },
  /** The next curator sweep: what is queued, what the next tick takes (one item) and its expected cost. Read-only, no model call. */
  hubKbCurationPlan: { scope: "hub", method: "GET", path: "/v1/kb/curation/plan", response: { kind: "json", schema: KbCurationPlanSchema }, status: [200], error: err },
  /**
   * The KB graph built from the hub's own read-only KB copy, limited to the domains the caller may read (console/browser tokens: all; a worker
   * token: the domains its host's wolves subscribe to). Query `domain` (one domain; 403 when the token may not read it, 404 when unknown),
   * `archivedWork` (true/false). Never writes. Same shape as a wolf's kb/graph.
   */
  /**
   * The pack structure snapshot (machines, wolves, workspaces, KB entries, open work; no live fields), cached 5 s on KB, work and inventory
   * revisions. Query `workspace` narrows to one workspace. Console/browser tokens see everything; a worker token only the workspaces its host's
   * wolves subscribe to, its own host and wolves. A workspace the token may not see is a 404, identical to one that does not exist.
   */
  hubGraph: { scope: "hub", method: "GET", path: "/v1/graph", response: { kind: "json", schema: PackGraphSchema }, status: [200], error: err },
  hubKbGraph: { scope: "hub", method: "GET", path: "/v1/kb/graph", response: { kind: "json", schema: KbGraphSchema }, status: [200], error: err },
  /**
   * One KB entry (body, wikilinks, backlinks; same shape as a wolf's kb/entries/:id) from the hub's read-only KB copy. Scoped like the graph:
   * console/browser tokens read every domain, a worker token only its host's subscribed domains (backlinks too). An entry in a domain the
   * token may not read answers 404, exactly like a missing one. A malformed id is 400.
   */
  hubKbEntry: { scope: "hub", method: "GET", path: "/v1/kb/entries/:id", response: { kind: "json", schema: KbEntryDetailSchema }, status: [200], error: err },
  /** KB sync: the hub's path -> contentHash manifest of one domain, with epoch, revision and the retention floor. Same domain filtering as changes. */
  hubKbManifest: { scope: "hub", method: "GET", path: "/v1/kb/domains/:domain/manifest", response: { kind: "json", schema: KbManifestResponseSchema }, status: [200], error: err },
  /** KB sync: send the worker's path -> hash manifest; get the differing files (up to maxBytes), the paths to delete, and `pending` paths that did not fit. */
  hubKbManifestDiff: { scope: "hub", method: "POST", path: "/v1/kb/domains/:domain/manifest-diff", body: KbManifestDiffRequestSchema, response: { kind: "json", schema: KbManifestDiffResponseSchema }, status: [200], error: err },
  /**
   * PUBLIC (no token): exchange a single-use pairing code (minted by `hubd pair`, valid ~10 minutes) for a per-device bearer token.
   * Body `{code, label, kind?, hostId?}`: the token's kind and hostId are fixed by the CODE (`hubd pair --kind worker|console|browser [--host-id]`); `kind`/`hostId` in the body are optional and must match the code (401 otherwise, the code is not consumed). Answers `{token, tokenId}`. The token is shown once; the hub keeps only its hash.
   * 401 `unauthorized` for an unknown, used, expired or mismatched code; 409 `busy` (retryable) while the token store is locked; 429 after 10 failed attempts a minute from one peer address; 400 `invalid_request` for a bad body. Every other hub route needs
   * `Authorization: Bearer <token>`; the identity comes from the token. `X-API-Key` and `X-Wolfpack-Actor` are not accepted or read.
   */
  hubPair: { scope: "hub", public: true, method: "POST", path: "/v1/pair", body: PairRequestSchema, response: { kind: "json", schema: PairResponseSchema }, status: [200], error: err },
  /** The hub's browser pairing page (static HTML + JS, public like hubPair): code + label form that POSTs hubPair with kind browser. `?code=` prefills. */
  /**
   * Device management. Callers: console/browser tokens (a worker token gets 403). `hubListDevices`: console/browser devices with
   * label, createdAt, lastUsedAt (about 5s stale) and `self`; never a token or hash. `hubRevokeDevice`: revokes one device (404 for an
   * unknown id or a worker token); a device MAY revoke itself (sign out; its own next request is 401). `?cascade=1` also revokes the devices it added (transitively). Refused with 409 `busy` when it would leave no console-kind token. `hubMintPairingCode`: a
   * single-use 10-minute code for a new BROWSER device (the same thing `hubd pair --kind browser --label` mints); at most 10 mints+revokes a minute per token (409 busy, retryable).
   * Revokes and mints are audit-logged (token id, never a secret).
   */
  hubListDevices: { scope: "hub", method: "GET", path: "/v1/tokens", response: { kind: "json", schema: DevicePageSchema }, status: [200], error: err },
  hubRevokeDevice: { scope: "hub", method: "DELETE", path: "/v1/tokens/:id", response: { kind: "json", schema: RevokeDeviceResponseSchema }, status: [200], error: err },
  /**
   * Per-person preferences (work-wolfpack-H1OQNIh): one JSON value per (person, key), the person taken from the bearer token (today every token is the single
   * owner identity, so all paired devices share it). GET answers `{value}` (`null` when nothing is stored). PUT `{value}` replaces it (atomic) and answers the stored value;
   * 400 `invalid_request` for a bad key (letters, digits, `.`, `_`, `-`, up to 64) or a value over 32 KB serialized.
   */
  hubGetPref: { scope: "hub", method: "GET", path: "/v1/prefs/:key", response: { kind: "json", schema: PrefResponseSchema }, status: [200], error: err },
  hubPutPref: { scope: "hub", method: "PUT", path: "/v1/prefs/:key", body: PrefBodySchema, response: { kind: "json", schema: PrefResponseSchema }, status: [200], error: err },
  /** Graph node positions (work-wolfpack-xvPaHx5): GET `{positions}`; PUT `{positions}` merges by node id (up to 2 MB) and answers `{stored}`, the total count. */
  hubGetGraphPositions: { scope: "hub", method: "GET", path: "/v1/graph/positions", response: { kind: "json", schema: GraphPositionsResponseSchema }, status: [200], error: err },
  hubPutGraphPositions: { scope: "hub", method: "PUT", path: "/v1/graph/positions", body: GraphPositionsBodySchema, response: { kind: "json", schema: GraphPositionsAckSchema }, status: [200], error: err },
  /** Speech-to-text (decision 0092): a short-lived Deepgram token minted from the key in the hub's Keys. 409 `not_configured` when no key is set (the console hides the mic); 502 `engine_error` when the vendor fails. */
  hubSttToken: { scope: "hub", method: "POST", path: "/v1/stt/token", response: { kind: "json", schema: z.object({ token: z.string() }) }, status: [200], error: err },
  /** `hubIssueToken`: owner only; a token for a scope (a wolf must be active on that machine and the machine in the pack, else 400). `hubGateToken`: owner only; a 5-minute device token carrying the gate marker. */
  hubIssueToken: { scope: "hub", method: "POST", path: "/v1/tokens", body: IssueTokenRequestSchema, response: { kind: "json", schema: IssueTokenResponseSchema }, status: [200], error: err },
  hubGateToken: { scope: "hub", method: "POST", path: "/v1/tokens/:id/gate", response: { kind: "json", schema: GateTokenResponseSchema }, status: [200], error: err },
  hubMintPairingCode: { scope: "hub", method: "POST", path: "/v1/tokens/pairing-codes", body: MintPairingCodeRequestSchema, response: { kind: "json", schema: MintPairingCodeResponseSchema }, status: [200], error: err },
  /** PUBLIC (no token): the machine installer, a POSIX shell script (`curl -fsSL <hub>/v1/install | sh -s -- --hub <hub> --code <code>`). It carries no secret and names no host; it redeems a `machine:<id>` pairing code (hubMintPairingCode with `scope`, owner only) through hubPair. */
  hubInstall: { scope: "hub", public: true, method: "GET", path: "/v1/install", response: { kind: "bytes" }, status: [200], error: err },
  hubPairPage: { scope: "hub", public: true, method: "GET", path: "/pair", response: { kind: "bytes" }, status: [200], error: err },
  /**
   * SSE (hubd): pack events, `id: <boot>:<seq>` + `data: <HubEvent json>`. `work.changed {itemId, event}` for every hub ledger
   * write (event = ledger event type), `kb.changed {entryIds}`; typed v1 envelope frames (`pack.revision`, `machine.online`, `machine.offline`, `wolf.state-changed`, `presence.changed`) carry `{id,type,at,actor,data}`. Live from connect; `Last-Event-ID` / `?from=`
   * replays from a bounded buffer, or answers `resync` when the cursor is older than the buffer (or from another hub boot).
   * Keepalive comments; never ends with `[DONE]`.
   */
  hubEvents: { scope: "hub", method: "GET", path: "/v1/events", response: { kind: "sse", event: HubEventSchema }, status: [200], error: err },
  /**
   * Live pack map ingest. Body `{v:1, events:[ActivityEvent]}` (64 KB max). Wolf (worker) tokens publish wolf/thread/subagent events AS A WOLF REGISTERED ON THEIR HOST;
   * console/browser tokens publish `owner` events only. The hub overwrites `pack`; invalid, spoofed and over-rate-limit events are dropped, never an error.
   * 202 `{accepted, dropped}`. Fan-out: `pack.activity` frames on hubEvents (no `id:` line; see PackActivityFrameSchema).
   */
  hubActivityIngest: { scope: "hub", method: "POST", path: "/v1/activity", body: ActivityBatchSchema, response: { kind: "json", schema: ActivityIngestResponseSchema }, status: [202], error: err },
  /** Current presence of the caller's pack (wolves, threads, subagents, owner), expired entries removed. */
  hubActivityPresence: { scope: "hub", method: "GET", path: "/v1/activity/presence", response: { kind: "json", schema: PresenceSnapshotSchema }, status: [200], error: err },
  /** Daily usage summaries (10-usage §7), oldest day first (sorted by day, machine, wolf, workspace, step, item, model). Query: since, until, wolf, machine, workspace, item, step, cursor, limit. Owner and device tokens (403 for a worker token). */
  hubUsage: { scope: "hub", method: "GET", path: "/v1/usage", response: { kind: "json", schema: UsagePageSchema }, status: [200], error: err },
  /** Grouped usage totals, `by` = wolf | machine | workspace | step | item | model | day, same filters. Owner and device tokens. */
  hubUsageStats: { scope: "hub", method: "GET", path: "/v1/usage/stats", response: { kind: "json", schema: UsageStatsSchema }, status: [200], error: err },
  /** Post one machine day summary; replaces that (machine, day). Owner and device tokens, or a worker token whose host id equals body.machine. Emits `usage.summary`. */
  hubUsagePost: { scope: "hub", method: "POST", path: "/v1/usage", body: UsageSummaryBodySchema, response: { kind: "json", schema: UsageSummaryAckSchema }, status: [200], error: err },
  /** Merged Activity history (activity store, work ledger, KB ledger), newest first. Query: verb, actor, targetKind, targetId, workspace, since, until (epoch ms), limit, cursor. Owner and device tokens see every workspace; a worker token only the workspaces its host subscribes to (a foreign workspace answers like a missing one). */
  hubActivityHistory: { scope: "hub", method: "GET", path: "/v1/activity/history", response: { kind: "json", schema: ActivityHistoryPageSchema }, status: [200], error: err },
  /** In-memory activity counters per wolf (accepted, rejected by reason, rate-limited, derived-published, queue-dropped). Owner and device tokens only (403 for a worker token). */
  hubActivityStats: { scope: "hub", method: "GET", path: "/v1/activity/stats", response: { kind: "json", schema: ActivityStatsSchema }, status: [200], error: err },
  /**
   * Graduation, step 1: start a background job that distills the work item into KB contribution entries and leaves a
   * preview with a confirmation token. Answers at once with the job `{jobId, kind, state: "running", startedAt}`; a start
   * while a preview for the item is running returns that job (409 `busy` while a confirm runs). Nothing is sent or archived (the wolf folds the item's pending
   * tagged observations into its Record first, on its own model and pool). No body. Poll `graduationStatus`.
   * 404 `not_found` for an unknown wolf, 400 `invalid_request` for a malformed id, 409 `memory_unavailable` when the wolf has no
   * Work API / KB / graduation support. A not-ready item, a failed drain or distill is reported by the status as an error.
   */
  previewGraduation: { method: "POST", path: "/v1/wolves/:name/work/:id/graduate/preview", response: { kind: "json", schema: GraduationJobSchema }, status: [200], error: err },
  /**
   * Graduation, step 2: start a background job that sends a previewed graduation. All or nothing: the contributions go
   * to the librarian's inbox, then the item is marked graduated and archived with its tasks, every conversation bound
   * to it unbinds and its feature thread closes. Answers at once with the job (the running one when a confirm for the item
   * runs; 409 `busy` while a preview of it runs). 400 `invalid_request` for a bad body. A stale token, a not-ready item or a failed write shows in the status as an error
   * (`preview_stale`, `not_ready`, `engine_error`) with nothing archived.
   */
  confirmGraduation: { method: "POST", path: "/v1/wolves/:name/work/:id/graduate/confirm", body: GraduationConfirmBodySchema, response: { kind: "json", schema: GraduationJobSchema }, status: [200], error: err },
  /**
   * The state of the item's graduation job on this wolf (see GraduationStatus). After a wolfd restart a finished preview
   * is recovered from its token file (`preview_ready`) while it has not expired.
   */
  graduationStatus: { method: "GET", path: "/v1/wolves/:name/work/:id/graduate/status", response: { kind: "json", schema: GraduationStatusSchema }, status: [200], error: err },
  /**
   * How many pending observations in this wolf's pool a graduation of the item would fold (tagged with the item or its descendant
   * tasks), split per work item. Only this wolf's pool is read: a work item has a single assignee.
   */
  graduationObservations: { method: "GET", path: "/v1/wolves/:name/work/:id/graduate/observations", response: { kind: "json", schema: GraduationObservationsSchema }, status: [200], error: err },
  /**
   * The KB graph, served by any wolf with KB roots (read-only; 409 `kb_unavailable` without them). Query: `domain` (one domain; unknown = 404 `not_found`),
   * and the layer flags `archivedWork`, `denTopics` (`true`|`false`, default false; anything else is 400 `invalid_request`).
   * `denTopics` adds the serving wolf's own den topics only. Work items hang off one `fac:<domain>` Factory node per domain (sourced from the Work API, else the KB work files); there are no cross-entry relation edges.
   */
  getKbGraph: { method: "GET", path: "/v1/wolves/:name/kb/graph", response: { kind: "json", schema: KbGraphSchema }, status: [200], error: err },
  /** One KB entry (frontmatter, body, wikilinks, backlinks). Any wolf with KB roots. 400 malformed id, 404 unknown, 409 `kb_unavailable`. */
  getKbEntry: { method: "GET", path: "/v1/wolves/:name/kb/entries/:id", response: { kind: "json", schema: KbEntryDetailSchema }, status: [200], error: err },
  /**
   * The hub registry: hosts, wolves, domains, subscriptions (subscription id = `<wolf>:<domain>`). Reads: any actor. Writes
   * (create/update/delete/retire) need an operator actor, else 403 `forbidden`. Creating a wolf writes ONLY the entry (no provisioning).
   * `registryRetireWolf` sets status retired and releases every claim the wolf holds (work.unbound); `released` lists the item ids.
   * Retire order: the registry entry is written FIRST (status retired), the claims are released SECOND. If the release fails the
   * answer is an error saying the wolf is retired but claims remain; retrying retire is safe (it releases what is still held).
   * A retired wolf's `hubHoldWork` is 403 `forbidden`; a wolf with no registry entry is unaffected. Creating a wolf with a `status`
   * field is 400; deleting a wolf that holds claims is 409 `conflict` (retire it first).
   * Every write regenerates domains.yaml in the hub data dir. 404 unknown name, 409 `conflict` on a duplicate create.
   */
  registryListHosts: { scope: "hub", method: "GET", path: "/v1/registry/hosts", response: { kind: "json", schema: R.RegistryHostsResponseSchema }, status: [200], error: err },
  registryGetHost: { scope: "hub", method: "GET", path: "/v1/registry/hosts/:name", response: { kind: "json", schema: R.RegistryHostResponseSchema }, status: [200], error: err },
  registryCreateHost: { scope: "hub", method: "POST", path: "/v1/registry/hosts", body: R.RegistryHostSchema, response: { kind: "json", schema: R.RegistryHostResponseSchema }, status: [200,201], error: err },
  registryUpdateHost: { scope: "hub", method: "PATCH", path: "/v1/registry/hosts/:name", body: R.UpdateRegistryHostRequestSchema, response: { kind: "json", schema: R.RegistryHostResponseSchema }, status: [200], error: err },
  registryDeleteHost: { scope: "hub", method: "DELETE", path: "/v1/registry/hosts/:name", response: { kind: "json", schema: R.RegistryDeleteResponseSchema }, status: [200], error: err },
  registryListWolves: { scope: "hub", method: "GET", path: "/v1/registry/wolves", response: { kind: "json", schema: R.RegistryWolvesResponseSchema }, status: [200], error: err },
  registryGetWolf: { scope: "hub", method: "GET", path: "/v1/registry/wolves/:name", response: { kind: "json", schema: R.RegistryWolfResponseSchema }, status: [200], error: err },
  registryCreateWolf: { scope: "hub", method: "POST", path: "/v1/registry/wolves", body: R.RegistryWolfSchema, response: { kind: "json", schema: R.RegistryWolfResponseSchema }, status: [200,201], error: err },
  registryUpdateWolf: { scope: "hub", method: "PATCH", path: "/v1/registry/wolves/:name", body: R.UpdateRegistryWolfRequestSchema, response: { kind: "json", schema: R.RegistryWolfResponseSchema }, status: [200], error: err },
  registryDeleteWolf: { scope: "hub", method: "DELETE", path: "/v1/registry/wolves/:name", response: { kind: "json", schema: R.RegistryDeleteResponseSchema }, status: [200], error: err },
  registryRetireWolf: { scope: "hub", method: "POST", path: "/v1/registry/wolves/:name/retire", response: { kind: "json", schema: R.RetireWolfResponseSchema }, status: [200], error: err },
  registryListDomains: { scope: "hub", method: "GET", path: "/v1/registry/domains", response: { kind: "json", schema: R.RegistryDomainsResponseSchema }, status: [200], error: err },
  registryGetDomain: { scope: "hub", method: "GET", path: "/v1/registry/domains/:name", response: { kind: "json", schema: R.RegistryDomainResponseSchema }, status: [200], error: err },
  registryCreateDomain: { scope: "hub", method: "POST", path: "/v1/registry/domains", body: R.RegistryDomainSchema, response: { kind: "json", schema: R.RegistryDomainResponseSchema }, status: [200,201], error: err },
  registryUpdateDomain: { scope: "hub", method: "PATCH", path: "/v1/registry/domains/:name", body: R.UpdateRegistryDomainRequestSchema, response: { kind: "json", schema: R.RegistryDomainResponseSchema }, status: [200], error: err },
  registryDeleteDomain: { scope: "hub", method: "DELETE", path: "/v1/registry/domains/:name", response: { kind: "json", schema: R.RegistryDeleteResponseSchema }, status: [200], error: err },
  registryListSubscriptions: { scope: "hub", method: "GET", path: "/v1/registry/subscriptions", response: { kind: "json", schema: R.RegistrySubscriptionsResponseSchema }, status: [200], error: err },
  registryGetSubscription: { scope: "hub", method: "GET", path: "/v1/registry/subscriptions/:name", response: { kind: "json", schema: R.RegistrySubscriptionResponseSchema }, status: [200], error: err },
  registryCreateSubscription: { scope: "hub", method: "POST", path: "/v1/registry/subscriptions", body: R.RegistrySubscriptionSchema, response: { kind: "json", schema: R.RegistrySubscriptionResponseSchema }, status: [200, 201], error: err },
  registryDeleteSubscription: { scope: "hub", method: "DELETE", path: "/v1/registry/subscriptions/:name", response: { kind: "json", schema: R.RegistryDeleteResponseSchema }, status: [200], error: err },
  registryListInstances: { scope: "hub", method: "GET", path: "/v1/registry/instances", response: { kind: "json", schema: R.RegistryInstancesResponseSchema }, status: [200], error: err },
} as const satisfies Record<string, RouteDef>;

export type RouteName = keyof typeof ROUTES;

export interface RouteMatch {
  name: RouteName;
  route: RouteDef;
  params: Record<string, string>;
}

const compiled = (Object.entries(ROUTES) as [RouteName, RouteDef][]).map(([name, route]) => ({
  name,
  route,
  segments: route.path.split("/").filter(Boolean),
}));

/** Match a request to a route. `undefined` = no such path; `"method"` = path exists, wrong method. */
export function matchRoute(method: string, pathname: string): RouteMatch | "method" | undefined {
  const parts = pathname.split("/").filter(Boolean);
  let pathHit = false;
  for (const c of compiled) {
    if (c.segments.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < parts.length && ok; i++) {
      const seg = c.segments[i];
      if (seg.startsWith(":")) {
        try {
          params[seg.slice(1)] = decodeURIComponent(parts[i]);
        } catch {
          ok = false;
        }
      } else ok = seg === parts[i];
    }
    if (!ok) continue;
    pathHit = true;
    if (c.route.method === method) return { name: c.name, route: c.route, params };
  }
  return pathHit ? "method" : undefined;
}

/** Build a concrete path from a route pattern, URL-encoding params. */
export function buildPath(name: RouteName, params: Record<string, string> = {}): string {
  return ROUTES[name].path.replace(/:(\w+)/g, (_, k: string) => encodeURIComponent(params[k] ?? ""));
}

/** Which wolf a wolf-scoped /v1 request belongs to (hub and workerd both use this, so both decode the thread id identically via matchRoute's decodeURIComponent): the name in `wolves/:name/*`, or the prefix of the thread id `<wolf>/<rest>`. */
export function wolfForRoute(params: Record<string, string>, query?: URLSearchParams): string | undefined {
  if (params.name !== undefined) return params.name;
  const q = query?.get("wolf");
  if (q) return q;
  if (params.id !== undefined) {
    const i = params.id.indexOf("/");
    return i > 0 ? params.id.slice(0, i) : undefined;
  }
  return undefined;
}
