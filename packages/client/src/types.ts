/**
 * Wire types are owned by @wolfpack/protocol; re-exported here so SDK
 * consumers keep a single import site. SDK-level types stay local.
 */
import type { Actor, AnyThreadSummary, SessionSizes, PutThreadFocusBody, ThreadFocus, ThreadPatch, ThreadContext, ThreadSettings, ThreadSettingsResponse, CreateThreadBody, LedgerEntry, CardAnswers, PendingCard, Attachment, AttachmentRef, ConsolidateResponse, ConsolidateAnswer, ErrorCode, KbEntryDetail, KbGraph, MemoryEvent, MemoryStatus, MemoryObservations, MemoryTopics, KeepLocalResponse, MemoryTree, MemoryNodeObservations, WolfEvent, HubEvent, MemoryTopic, PromoteResponse, SubmitAck, ThreadDetail, ThreadEvent as ProtocolThreadEvent, ThreadSummary, SubagentSummary, WhenBusy, WolfSummary, WorkRecordResponse, WorkListResponse, WorkItemResponse, WorkspaceStatus, WorkspaceBranches, ThreadGit, ThreadCost, KbActivityResponse, GraduationJob, GraduationObservations, GraduationStatus, DeviceList, MintPairingCodeResponse, PromptView, HubSettings, WolfSettingsView, RevealResponse, RestartResponse, CommandKind, CommandResponse } from "@wolfpack/protocol";
export type { Device, DeviceList, MintPairingCodeResponse } from "@wolfpack/protocol";

export type {
  Actor,
  Attachment,
  LedgerEntry,
  LedgerKind,
  LedgerParty,
  SubagentState,
  AttachmentRef,
  SubmitAck,
  ThreadDetail,
  ThreadMessage,
  ThreadObject,
  ThreadToolCall,
  ThreadSummary,
  SubagentSummary,
  AnyThreadSummary,
  ThreadWorkspace,
  WhenBusy,
  WolfSummary,
  WorkspaceStatus,
  WorkspaceBranches,
  ThreadGit,
  ThreadCost,
} from "@wolfpack/protocol";

/**
 * The event union as the SDK surfaces it: protocol events minus `snapshot`
 * (the in-process client never resends baselines) and with `actor` optional,
 * so consumers that build or ignore actor keep compiling. The mock always sets it.
 */
export type ThreadEvent = ProtocolThreadEvent extends infer E
  ? E extends { type: "snapshot" }
    ? never
    : E extends unknown
      ? Omit<E, "actor"> & { actor?: Actor }
      : never
  : never;
/** A snapshot baseline frame (see {@link WatchOptions.onSnapshot}). */
export type SnapshotEvent = Extract<ProtocolThreadEvent, { type: "snapshot" }>;
export type ThreadEventType = ThreadEvent["type"];

export type { PromptView, HubSettings, WolfSettingsView, RevealResponse, RestartResponse } from "@wolfpack/protocol";
export type { ThreadContext, CreateThreadBody, ThreadSettings, ThreadSettingsPatch, ThreadPatch, ThreadFocus, PutThreadFocusBody, ThreadSettingsResponse, ThreadTier } from "@wolfpack/protocol";
export type { WolfEvent, WolfEventType, HubEvent, HubEventType, CardOutcome } from "@wolfpack/protocol";
export type { Card, CardAnswers, CardClosed, CardField, CardFieldAnswer, CardFieldKind, ConfirmFieldAnswer, MultiFieldAnswer, TextFieldAnswer, CardOption, CardBrief, PendingCard, ThreadStatus } from "@wolfpack/protocol";
export type { ConsolidateResponse, ConsolidateAnswer, ConsolidateStartedResponse, LastConsolidate, PromoteResponse, MemoryEvent, MemoryEventType, MemoryTarget, MemoryStatus, MemoryTopic, MemoryTopicRef, MemoryObservation, MemoryObservations, MemoryTopics, MemoryTopicRow, KeepLocalResponse, MemoryTree, MemoryNodeObservations, BoundWork, MemoryState, MemoryPoolStatus, LastPromote, WorkRecordResponse, WorkItemResponse, GraduationPreview, GraduationContribution, GraduationResult, GraduationJob, GraduationJobKind, GraduationStatus, GraduationObservations, WorkListResponse, WorkListItem, SweepOutcome } from "@wolfpack/protocol";
/** Query of the hub KB activity route: `since` 7d|30d|all|ISO (default 30d), `before` cursor, `limit` 1..200 (default 50), `domain`. */
export interface KbActivityQuery {
  since?: string;
  before?: string;
  limit?: number;
  domain?: string;
}
export type { ActivityHistoryQuery, ActivityHistoryPage, ActivityHistoryRowWire as ActivityHistoryRow } from "@wolfpack/protocol";
import type { ActivityHistoryQuery, ActivityHistoryPage, V1ErrorCode } from "@wolfpack/protocol";
/** Body of POST /v1/activity: `events` are sent as given (the hub validates each one and drops the bad ones). */
export interface ActivityBatchBody {
  v: 1;
  events: readonly unknown[];
}
export interface PostActivityOptions {
  /** Sent as `Idempotency-Key`. */
  idempotencyKey?: string;
  /** Per-call timeout; default is the client's request timeout. */
  timeoutMs?: number;
}
/** `status` is the HTTP status for a posted batch or one of 401, 403, 404 (an old hub without the route, or a token that may not publish); any other failure throws. `accepted` and `dropped` are present on 202. */
export interface PostActivityResult {
  status: number;
  ok: boolean;
  accepted?: number;
  dropped?: number;
}
export type { KbActivityResponse, KbActivityChange, KbDecision, KbDecisionOutcome, HubSweepDecision } from "@wolfpack/protocol";
export type { KbGraph, KbGraphNode, KbGraphEdge, KbEntryDetail, KbNodeKind, KbEdgeKind } from "@wolfpack/protocol";

export type WolfStatus = WolfSummary["status"];
export type ThreadKind = ThreadSummary["kind"];

export interface SubmitOptions {
  /** What to do if a turn is already running. Default: "reject". */
  whenBusy?: WhenBusy;
  /** Uploaded attachments (see `uploadAttachment`) to send with the input; the input may then be empty. */
  attachments?: AttachmentRef[];
}

export interface UploadOptions {
  /** MIME type of the bytes (the wolf decides what it accepts). */
  mimeType: string;
  /** Original file name, kept for display. */
  name?: string;
}

export interface WatchOptions {
  /** Abort and reconnect when the stream carries no bytes (frames or keepalives) for this long. Default 60s. */
  idleMs?: number;
  /**
   * Resume point: the `<boot>:<seq>` id of the last frame you saw. Omit to replay the current/last turn from its start.
   * After a dropped connection `watch()` resumes by itself from the last frame's cursor (hub or direct, same route).
   */
  cursor?: string;
  /**
   * @deprecated Bare seq (this boot's), sent once as the first `Last-Event-ID`. The client no longer dedupes by it;
   * the server replays after it. Prefer `cursor`.
   */
  from?: number;
  /**
   * Snapshot fold. When the server cannot replay from `from` (stale cursor) it
   * sends a `snapshot` baseline instead. `watch()` never yields snapshots:
   * it hands the baseline to this callback (state as of `upToId`, plus any
   * partial in-flight turn) and treats `upToId` as the new cursor, so the
   * events that follow continue gap-free. Consumers should replace their local
   * thread state with `snapshot.thread` / `snapshot.inFlight`. HTTP client only;
   * the in-process mock never sends baselines.
   */
  onSnapshot?: (snapshot: SnapshotEvent) => void;
}

export interface ConsoleClient {
  listWolves(): Promise<WolfSummary[]>;
  /** Parents and live subagents; `all` adds the settled (done/failed/stopped) subagent threads. */
  listThreads(wolf: string, opts?: { all?: boolean; archived?: boolean }): Promise<AnyThreadSummary[]>;
  /** `limit` pages the transcript (newest page; with `before`, the page older than that cursor); omitted = all messages. */
  getThread(threadId: string, opts?: { limit?: number; before?: string }): Promise<ThreadDetail>;
  /** The subagent threads a thread spawned (any state), oldest first. Rejects NotFoundError for an unknown thread. Optional: the mock has no subagents. */
  listChildren?(threadId: string, opts?: { all?: boolean }): Promise<ThreadSummary[]>;
  /** A subagent thread's ledger (brief, steers, questions, owner messages, results), oldest first. Rejects NotFoundError for an unknown thread or one that is not a subagent. Optional like listChildren. */
  getLedger?(threadId: string): Promise<LedgerEntry[]>;
  // ---- header git tree ----
  /** Live git state of the thread's workspace (header popover). Rejects NotFoundError for an unknown thread or one without a git workspace. Optional: the mock has no git. */
  getWorkspaceBranches?(workspaceId: string): Promise<WorkspaceBranches>;
  getWorkspaceStatus?(threadId: string): Promise<WorkspaceStatus>;
  /** The lean git row of the thread page; `{worktree: null}` without a git workspace. Rejects NotFoundError for an unknown thread. Optional: the mock has no git. */
  getThreadGit?(threadId: string): Promise<ThreadGit>;
  /** The thread's token and cost totals from the usage ledger (`partial` when older rows were left out). Rejects NotFoundError for an unknown thread. Optional: the mock has no ledger. */
  getThreadCost?(threadId: string): Promise<ThreadCost>;
  // ---- /header git tree ----
  /**
   * Open a thread: `{kind:"home"}`, or `{kind:"feature", workItemId}` for a thread bound to that feature. Idempotent:
   * the same feature returns its existing thread. Optional: not every client has it.
   */
  createThread?(wolf: string, body: CreateThreadBody): Promise<ThreadSummary>;
  /** Acknowledges and returns; does NOT wait for the turn. Rejects with BusyError when whenBusy=reject and a turn is running. */
  submit(threadId: string, input: string, opts?: SubmitOptions): Promise<SubmitAck>;
  /** Stores one file on the thread's wolf and returns its reference for `submit`. Rejects with ProtocolError `invalid_request` for a type or size the wolf refuses. */
  uploadAttachment(threadId: string, data: Uint8Array | Blob, opts: UploadOptions): Promise<Attachment>;
  /** Fetches an uploaded attachment's bytes and stored mime type. Rejects with NotFoundError for an id the thread does not have. */
  getAttachment(threadId: string, attachmentId: string): Promise<{ bytes: Uint8Array; mimeType: string }>;
  /**
   * Answer a pending card (`callId` = the tool call that raised it, see `PendingCard`). Resolves that call with the
   * answer and starts the next turn; the ack is that turn's, or disposition `queued` while sibling cards still wait.
   * Rejects NotFoundError for an unknown / already-answered card, BusyError while a turn runs. Optional: the mock has no cards.
   */
  answerCard?(threadId: string, callId: string, answers: CardAnswers, tool?: string): Promise<SubmitAck>;
  /** Read one pending card (the ask session): reached page, saved page answers, bound-text drafts and the note, all kept on wolfd. Optional. */
  getCard?(threadId: string, callId: string): Promise<PendingCard>;
  /** Save one page of a paged (`ask`) card as a draft (Next / Back); nothing reaches the agent. Optional like answerCard. */
  saveCardPage?(threadId: string, callId: string, page: number, answers: CardAnswers, opts?: { goto?: number; stepsKey?: string }): Promise<void>;
  /** Submit a paged card: one tool result with every page and the note. 400 names missing required questions, 409 on a double submit or changed pages, 404 unknown card. Optional. */
  submitCard?(threadId: string, callId: string, body?: { answers?: CardAnswers; tool?: string; note?: { text?: string; attachments?: string[] }; stepsKey?: string }): Promise<SubmitAck>;
  /** Store the owner's note (text, upload ids) on a paged card; an empty note clears it. Optional. */
  putCardNote?(threadId: string, callId: string, note: { text?: string; attachments?: string[] }): Promise<void>;
  /** Hold typed text as the answer of question `qid` of a paged card, any page (not a chat message). Optional. */
  bindCardText?(threadId: string, callId: string, qid: string, text: string, attachments?: string[], multi?: { picked: string[]; others: string[] }, stepsKey?: string): Promise<void>;
  /** A frame file (self-contained HTML) under the wolf's frames directory, by relative path. NotFoundError when missing; ProtocolError `forbidden` / `too_large` / `invalid_request` for refused paths. Optional. */
  getFrameFile?(wolf: string, path: string, ifNoneMatch?: string): Promise<{ bytes: Uint8Array; mimeType: string; etag?: string; notModified?: boolean }>;
  /** Bytes of a rendered diagram by id (a card field's `diagram`). NotFoundError for anything but a published diagram. Optional. */
  getDiagram?(threadId: string, diagramId: string): Promise<{ bytes: Uint8Array; mimeType: string }>;
  /** Skip a pending card without answering: the agent is told, siblings count it as resolved. Errors as `answerCard`. Optional like it. */
  skipCard?(threadId: string, callId: string): Promise<SubmitAck>;
  /** The wolf's prompt registry with effective text, source, etag and editable flag. Optional: the mock has none. */
  listPrompts?(wolf: string): Promise<PromptView[]>;
  /** Write the wolf's override of an editable prompt. `ifMatch` (required) = the etag loaded; a stale one rejects ProtocolError `conflict`; non-editable `forbidden`; over 64 KB `too_large`. */
  putPrompt?(wolf: string, id: string, text: string, ifMatch: string): Promise<PromptView>;
  /** Remove the override (reset to the repo default). Errors as `putPrompt`. */
  resetPrompt?(wolf: string, id: string, ifMatch: string): Promise<PromptView>;
  /** The wolf's settings: wolf.yaml (secrets masked), env var names, editable keys, restart state. Never a secret value. Optional: the mock has none. */
  getWolfSettings?(wolf: string): Promise<WolfSettingsView>;
  /** Edit wolf.yaml (`set`: dotted key -> value|null). `ifMatch` = the etag loaded; stale: ProtocolError `conflict`; bad value / key: `invalid_request`. Applies on restart. */
  putWolfSettings?(wolf: string, set: Record<string, unknown>, ifMatch: string): Promise<WolfSettingsView>;
  /** Reveal ONE secret: an env var listed in the view or a wolf.yaml key. */
  revealWolfSetting?(wolf: string, source: "env" | "config", name: string): Promise<RevealResponse>;
  /** Start the work-creation flow on the wolf's home thread with the wolf's own resolved prompts. */
  /** Restart the wolf's wolfd. ProtocolError `conflict` when nothing supervises it. */
  restartWolf?(wolf: string): Promise<RestartResponse>;
  /** The thread's composer settings (model tier, auto-ship) and the model each tier resolves to. Optional: the mock keeps them in memory. */
  getThreadSettings?(threadId: string): Promise<ThreadSettingsResponse>;
  /** Change the thread: settings (persisted by the wolf; a tier change applies from the next turn) and/or close (`closed: true`, idempotent, a feature thread, the work item is untouched) / reopen (`closed: false`; ProtocolError `thread_graduated` when its work item graduated or is archived). Answers the thread summary. Rejects ProtocolError `invalid_request`, NotFoundError. */
  patchThread?(threadId: string, patch: ThreadPatch): Promise<ThreadSummary>;
  /** The thread's context size, window, thresholds and compaction history. Optional: the mock keeps fixed numbers. */
  getThreadContext?(threadId: string): Promise<ThreadContext>;
  /** Compact the thread's context now (allowed while a turn runs); the wolf announces thread-updated at start and finish. Optional. */
  compactThread?(threadId: string, instructions?: string): Promise<void>;
  /** Remove a closed feature thread. Rejects ProtocolError `thread_open` unless closed. Optional. */
  removeThread?(threadId: string): Promise<void>;
  // --- thread focus ---
  /** What the thread works on: `{workspace, itemId}`, both null for none. Optional: the mock keeps it in memory. */
  getThreadFocus?(threadId: string): Promise<ThreadFocus>;
  /** Archive a feature thread: hidden from the default list (`listThreads(wolf, {archived: true})` includes it), transcript still reads. Idempotent. Optional. */
  archiveThread?(threadId: string): Promise<void>;
  /** Session size per thread type (home, feature, subagent) for a wolf; no process bucket. Optional. */
  getSessionSizes?(wolf: string): Promise<SessionSizes>;
  /**
   * Focus the thread on a work item (task, issue or spike) and/or a workspace. Rejects ProtocolError `invalid_request` (not focusable,
   * another feature's), `thread_closed`, NotFoundError. Excludes nobody: another thread may focus the same item. Optional: the mock accepts any id.
   */
  setThreadFocus?(threadId: string, focus: PutThreadFocusBody): Promise<ThreadFocus>;
  /** Clear the thread's focus. Optional. */
  clearThreadFocus?(threadId: string): Promise<ThreadFocus>;
  // --- end thread focus ---
  /** Cards waiting for the operator on this wolf (the needs-you list). Optional like answerCard. */
  listCards?(wolf: string): Promise<PendingCard[]>;
  /** Remove a still-queued submission (the submit ack's messageId) so it never runs. Rejects ProtocolError `conflict` once it was taken, NotFoundError for an unknown id. Optional like answerCard. */
  withdrawSubmission?(threadId: string, messageId: string): Promise<void>;
  /** Ends the running turn; the event stream finishes with turn-end (reason "aborted"). */
  abort(threadId: string): Promise<void>;
  /** Replays from `from`, then continues live until turn-end (inclusive). */
  watch(threadId: string, opts?: WatchOptions): AsyncIterable<ThreadEvent>;
  /**
   * Live MemoryEvents of a wolf (its event stream); unknown event types are skipped. Never ends on its own: stop with
   * `signal`. Optional: not every client (e.g. the mock) has a wolf stream.
   */
  watchMemory?(wolf: string, opts?: { signal?: AbortSignal }): AsyncIterable<MemoryEvent>;
  /**
   * Live status/card changes of a wolf (thread-status, card-pending, card-settled; `resync` = refetch). Starts with a
   * baseline of the current state, resumes across reconnects. Never ends on its own: stop with `signal`. Optional like watchMemory.
   */
  watchActivity?(wolf: string, opts?: { from?: string; signal?: AbortSignal; idleMs?: number }): AsyncIterable<WolfEvent>;
  /**
   * The pack's hub events (work.changed, kb.changed; `resync` = refetch), resuming across reconnects with
   * Last-Event-ID. Needs a hub. Never ends on its own: stop with `signal`. Optional like watchActivity.
   */
  watchHubEvents?(opts?: { from?: string; signal?: AbortSignal; idleMs?: number }): AsyncIterable<HubEvent>;
  /**
   * Fold the wolf's observation pool into session topics; resolves with counts and topic ids. Rejects with a
   * ProtocolError `memory_unavailable` when the wolf's memory is inert or not loaded. Optional like watchMemory.
   */
  consolidateMemory?(wolf: string): Promise<ConsolidateAnswer>;
  /**
   * Start promote as a background job; resolves at once with `{jobId, status}`. `status` is `"already_running"` (with
   * the running job's id) instead of rejecting when one is in flight. The outcome arrives as promote_finished /
   * promote_failed MemoryEvents with that jobId (watchMemory). Rejects with ProtocolError `memory_unavailable` or
   * `promote_unavailable` (no KB roots). Optional like watchMemory.
   */
  promoteMemory?(wolf: string, opts?: { ids?: string[] }): Promise<PromoteResponse>;
  /**
   * Read-only memory status of a wolf (`thread`: report that thread's bound work item): state with reason, pool vs thresholds, session/den topic lists, last promote.
   * Resolves (does not reject) when memory is inert or off: that is the state. Optional like watchMemory.
   */
  getMemoryStatus?(wolf: string, opts?: { thread?: string }): Promise<MemoryStatus>;
  /** One den or session topic with its body (`scope` picks the store; default den, then session). Rejects NotFoundError for an unknown topic. */
  /** The wolf's current observation pool, newest first (`limit`: keep the newest n). Rejects with `memory_unavailable` when memory is inert or off. Optional like watchMemory. */
  getMemoryObservations?(wolf: string, opts?: { limit?: number }): Promise<MemoryObservations>;
  /** Every session topic with size, sources, state and keep-local, plus retired ones and the byte budget. Optional like watchMemory. */
  getMemorySessionTopics?(wolf: string): Promise<MemoryTopics>;
  /** Set or clear a session topic's keep-local flag. Rejects NotFoundError for an unknown topic. */
  putMemoryKeepLocal?(wolf: string, topicId: string, keepLocal: boolean): Promise<KeepLocalResponse>;
  /** Observation counts per feature → task (pending, and archived in the last 7 days). Optional like watchMemory. */
  getMemoryTree?(wolf: string): Promise<MemoryTree>;
  /** The observations behind one tree node (a work id or `den`). */
  getMemoryNodeObservations?(wolf: string, workId: string, opts?: { limit?: number }): Promise<MemoryNodeObservations>;
  getMemoryTopic?(wolf: string, topicId: string, opts?: { scope?: "den" | "session" }): Promise<MemoryTopic>;
  /** The domain's work items via the wolf's Work API client (graduated and archived only with `graduated`). Rejects with `memory_unavailable` when the wolf has no Work API. Optional like watchMemory. */
  listWork?(wolf: string, opts: { domain: string; graduated?: boolean }): Promise<WorkListResponse>;
  /**
   * Hub only: claim a work item for the client's actor (compare-and-set on the hub). Rejects ProtocolError `conflict` (the message names
   * the holder) when another wolf holds it or its feature. Optional like watchMemory.
   */
  claimWork?(workId: string, wolf?: string): Promise<WorkItemResponse>;
  /** Hub only: one single-field PATCH of a work item (e.g. `{assignee}`); rejects with the hub's error. Optional like watchMemory. */
  patchWork?(workId: string, op: { assignee: string } | { moveTo: string | null }): Promise<WorkItemResponse>;
  /** Hub only: release a claim (the holder or the operator). Leaves the stage alone. Rejects `conflict` for anyone else. */
  releaseWork?(workId: string, wolf?: string): Promise<WorkItemResponse>;
  /** Hub only: paired devices / revoke one / mint a pairing code for a new one (device management routes). Optional like watchMemory. */
  listDevices?(): Promise<DeviceList>;
  revokeDevice?(id: string, opts?: { cascade?: boolean }): Promise<{ revoked: string; self: boolean; cascaded: string[] }>;
  mintPairingCode?(label?: string): Promise<MintPairingCodeResponse>;
  /** Hub only: run one command on a machine through the command channel. 409/504 come back as a result with `ok: false`. */
  machineCommand?(hostId: string, cmd: { kind: CommandKind; args?: unknown; sealed?: string; id?: string }): Promise<CommandResponse>;
  /** The Record of a work item, via the wolf's Work API client. Rejects NotFoundError for an unknown item. */
  getWorkRecord?(wolf: string, workId: string): Promise<WorkRecordResponse>;
  /**
   * Graduation step 1: start the background job that distills the work item into KB contribution entries. Answers at once with the
   * running job (the running one if a job for the item runs). Read the outcome with `graduationStatus`. Rejects `memory_unavailable` (no Work API).
   */
  startGraduationPreview?(wolf: string, workId: string): Promise<GraduationJob>;
  /** Graduation step 2: start the background job that sends the previewed graduation (all or nothing). Answers at once with the job. */
  startGraduationConfirm?(wolf: string, workId: string, token: string): Promise<GraduationJob>;
  /** Where the item's graduation job stands: none, running, preview_ready (with the preview), graduated, or error (with the code). */
  graduationStatus?(wolf: string, workId: string): Promise<GraduationStatus>;
  /** The pending observations in the wolf's pool a graduation of the item would fold, per work item. */
  graduationObservations?(wolf: string, workId: string): Promise<GraduationObservations>;
  /** The KB graph (librarian wolf only; rejects ProtocolError `kb_unavailable` elsewhere, NotFoundError for an unknown domain). Layers default off. */
  getKbGraph?(wolf: string, opts?: { domain?: string; archivedWork?: boolean; denTopics?: boolean }): Promise<KbGraph>;
  /** True when the KB graph comes from the hub's own KB copy (relay mode): then use getHubKbGraph, no KB wolf needed. */
  readonly kbFromHub?: boolean;
  /** The KB graph from the hub's read-only KB copy, limited to the domains the token may read. */
  getHubKbGraph?(opts?: { domain?: string; archivedWork?: boolean }): Promise<KbGraph>;
  /** The hub curator's activity (GET /v1/kb/activity): incoming, decisions, recent changes. Hub clients only. */
  /** The hub's prompts, effective config (secrets masked) and package version. Console/browser tokens only. Optional: needs a hub. */
  getHubSettings?(): Promise<HubSettings>;
  getKbActivity?(query?: KbActivityQuery): Promise<KbActivityResponse>;
  getActivityHistory?(query?: ActivityHistoryQuery): Promise<ActivityHistoryPage>;
  postActivity?(batch: ActivityBatchBody, opts?: PostActivityOptions): Promise<PostActivityResult>;
  /** One KB entry from the hub's read-only KB copy, scoped to the token's readable domains. */
  getHubKbEntry?(id: string): Promise<KbEntryDetail>;
  /** One KB entry with its body, wikilinks and backlinks (librarian only). Rejects NotFoundError for an unknown entry. */
  getKbEntry?(wolf: string, id: string): Promise<KbEntryDetail>;
}

export class BusyError extends Error {
  constructor(public readonly threadId: string, public readonly details?: Record<string, string | number>) {
    super(`thread ${threadId} is busy`);
    this.name = "BusyError";
  }
}

export class NotFoundError extends Error {
  constructor(what: string) {
    super(`not found: ${what}`);
    this.name = "NotFoundError";
  }
}

/** Any protocol error envelope that has no dedicated class (match by `code`, not HTTP status). */
export class ProtocolError extends Error {
  constructor(
    /** A legacy code, or a v1 code the legacy table does not know (kept as the hub sent it, never rewritten to engine_error). */
    public readonly code: ErrorCode | V1ErrorCode,
    message: string,
    public readonly retryable: boolean,
    /** Structured facts from the error envelope (a hub `conflict` carries `{holder}`). */
    public readonly details?: Record<string, string | number>,
  ) {
    super(message);
    this.name = "ProtocolError";
  }
}
