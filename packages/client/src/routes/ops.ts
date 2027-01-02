/**
 * The route -> method registry for the core systems: ONE entry per /v1 route (`op(method, path)`), grouped by namespace. The client
 * (client.ts) is built from this object, and the coverage test walks it against V1_ROUTES. Naming: `client.<namespace>.<verb>`;
 * CRUD verbs are list / get / create / update / delete, anything else is named for what it does.
 *
 * Types come from the protocol schemas (`I<typeof XSchema>`); the few minimal-shape routes protocol does not export live in wire.ts.
 */
import type {
  AnswerCardRequestSchema,
  BindCardTextBodySchema,
  CardNoteBodySchema,
  PendingCardSchema,
  SaveCardPageBodySchema,
  SubmitCardBodySchema,
  BatchPatchRequestSchema,
  CompactAckSchema,
  CompactBodySchema,
  FreshStartAckSchema,
  FreshStartBodySchema,
  FreshStartPageBodySchema,
  CreateThreadBodyVariantsSchema,
  DeviceSchema,
  CreateWorkRequestSchema,
  DeleteWorkResponseSchema,
  CreateSendKeyBodySchema,
  CreatedSendKeySchema,
  CreateWolfMessageBodySchema,
  SendKeySchema,
  DeclineWolfMessageBodySchema,
  PromoteWolfMessageResponseSchema,
  WolfMessageListResponseSchema,
  WolfMessageResponseSchema,
  DirectGraduateBodySchema,
  DirectGraduateResponseSchema,
  GraduationConfirmBodySchema,
  GraduationObservationsSchema,
  GraduationPreviewBodySchema,
  GraduationStartSchema,
  GraduationStatusSchema,
  ListPromptsResponseSchema,
  ListSystemMapsResponseSchema,
  MachineKeyAckBodySchema,
  MintPairingCodeRequestSchema,
  MintPairingCodeResponseSchema,
  PageOf,
  PairRequestSchema,
  PairResponseSchema,
  SinglePatchWorkOpSchema,
  RecordAppendBodySchema,
  RecordAppendResponseSchema,
  BatchPatchResponseSchema,
  PromptViewSchema,
  PutPromptBodySchema,
  DeleteSkillResponseSchema,
  ListSkillsResponseSchema,
  PutSkillBodySchema,
  SkillViewSchema,
  PutWolfSettingsBodySchema,
  RemoveThreadResponseSchema,
  RestartResponseSchema,
  RevokeDeviceResponseSchema,
  SkipCardRequestSchema,
  SubmitAckSchema,
  SubmitRequestSchema,
  AnyThreadSummarySchema,
  LedgerResponseSchema,
  ThreadContextSchema,
  ThreadGitSchema,
  ThreadCostSchema,
  ThreadCostSplitSchema,
  ThreadDetailSchema,
  ThreadModelSchema,
  ThreadPatchSchema,
  ThreadSummarySchema,
  WolfSettingsViewSchema,
  RevealBodySchema,
  RevealResponseSchema,
  WorkItemResponseSchema,
  WorkListItemSchema,
  WorkRecordResponseSchema,
  PackGraph,
  MemoryTreeSchema,
  MemoryNodeObservationsSchema,
  ConsolidateAnswerSchema,
  KeepLocalBodySchema,
  KeepLocalResponseSchema,
  MemoryTopicSchema,
  HubEvent,
  HubSettingsSchema,
  KbActivityResponseSchema,
  KbEntryDetailSchema,
  KbGraphSchema,
  KbCurationPlanSchema,
  KbSettingsPatchSchema,
  KbSettingsViewSchema,
  KbManageResponseSchema,
  KbHistoryResponseSchema,
  KbRetireRequestSchema,
  KbMoveRequestSchema,
  KbDeleteRequestSchema,
  KbRestoreRequestSchema,
  MemoryObservationsSchema,
  MemoryPlanSchema,
  MemorySettingsPatchSchema,
  MemorySettingsUpdateSchema,
  MemorySettingsViewSchema,
  MemoryStatusSchema,
  MemoryTopicsSchema,
  GraphPositionsAckSchema,
  GraphPositionsBodySchema,
  GraphPositionsResponseSchema,
  PrefBodySchema,
  PackHealthSchema,
  PackSkillListSchema,
  ModelCatalogSchema,
  ModelCatalogQuerySchema,
  NeedsYouSchema,
  PushStatusSchema,
  PushSubscriptionBodySchema,
  UpdateNotesQuerySchema,
  UpdateNotesSchema,
  UpdatesViewSchema,
  PrefResponseSchema,
  PresenceResponseSchema,
  LoadHistoryResponseSchema,
  RegistryInstancesResponseSchema,
  PromoteBodySchema,
  PromoteResponseSchema,
  RebuildPreviewRequestSchema,
  RebuildPreviewResponseSchema,
  V1Event,
  KbSearchBody,
  KbSearchResponse,
  ThreadChangesResponseSchema,
  ThreadChangeSetResponseSchema,
  WorkspaceBaseDiffResponseSchema,
  WorkspaceDiffResponseSchema,
  WorkspaceEvent,
  WorkspaceFileResponseSchema,
  WorkspaceListingResponseSchema,
  WorkspaceTreeResponseSchema,
  WorkspaceCleanupPlanBody,
  WorkspaceCleanupPlanResponseSchema,
  WorkspaceCleanupApplyBody,
  WorkspaceCleanupApplyResponseSchema,
  WorkspaceRebuildPlanBody,
  WorkspaceRebuildPlanResponseSchema,
  WorkspaceRebuildBody,
  WorkspaceRebuildStartResponseSchema,
  WorkspaceRebuildJobSchema,
  WorkspaceRebuildAbortResponseSchema,
  WorkspaceBranchesSchema,
  WorkspaceCreateBody,
  WorkspaceDeleteResponseSchema,
  WorkspaceDocPutBody,
  WorkspaceDocPutResponseSchema,
  WorkspaceDocRevisionsSchema,
  WorkspaceDocSchema,
  WorkspaceInstructionsManifestSchema,
  WorkspaceShapePutBody,
  WorkspaceShapePutResponseSchema,
  WorkspaceSummarySchema,
  WorkspaceUpdateBody,
  WorkspaceViewSchema,
  FlushWorkObservationsResponseSchema,
  LoopRunResultBodySchema,
  LoopAttentionClearResponseSchema,
  LoopDraftBodySchema,
  LoopDraftResponseSchema,
  LoopRunSchema,
  LoopsResponseSchema,
  PostWorkObservationsBodySchema,
  PostWorkObservationsResponseSchema,
  WorkObservationsResponseSchema,
  MaintenanceKbRetireBodySchema,
  MaintenanceKbRetireResponseSchema,
  MaintenanceRebuildBodySchema,
  MaintenanceRebuildResponseSchema,
  ActivityBatch,
  ActivityHistoryPageSchema,
  ActivityHistoryQuery,
  ActivityIngestResponse,
  PresenceSnapshotSchema,
  CommandResponseSchema,
  AbortResponseSchema,
  ApprovalListResponseSchema,
  DecideRequestsBodySchema,
  DecideRequestsResponseSchema,
  CreateApprovalRequestBodySchema,
  ApprovalResponseSchema,
  AttachmentSchema,
  ThreadEventSchema,
  WorkWriteItemSchema,
  LimitsPostAckSchema,
  LimitsPostBodySchema,
  LimitsViewSchema,
} from "@wolfpack/protocol";
import type {
  AckConnectionChangeBody,
  ConnectionDetailResponse,
  ConnectionResponseSchema,
  ConnectionRulesResponse,
  ClaimToolAskBody,
  FileToolAskBody,
  ListToolAsksResponse,
  ToolAskResponse,
  ToolAskResultBody,
  ConnectionStatusBody,
  CreateConnectionBody,
  FinishSignInBody,
  GoogleClientStatus,
  PutGoogleClientBody,
  StartSignInBody,
  ListConnectionChangesResponse,
  ListConnectionsResponse,
  PublishCatalogueBody,
  PutToolRulesBody,
  ReplaceConnectionKeyBody,
  ArchiveThreadResponse,
  GraduationJob,
  GraduationObservations,
  GraduationStatus,
  WorkRecordResponse,
  SubagentSummary,
  KbEntryDetail,
  KbGraph,
  MemoryEvent,
  PendingCard,
  SessionSizes,
  ThreadSettingsResponse,
  WolfEvent,
  WorkspaceStatus,
} from "@wolfpack/protocol";
import type {
  AppendRecordBody,
  ConsolePresenceBody,
  ContributionBody,
  ContributionRef,
  EventsQueryIn,
  KbCommitRef,
  KbMatchBody,
  KbMatchResult,
  PackDoc,
  PackEntry,
  PackPatchBody,
  PackPutBody,
  PackRev,
  UsageFilterQuery,
  UsageRecordBody,
  UsageRow,
  UsageStats,
  Focus,
  Health,
  MachineCommandBody,
  MachineKeys,
  MachineCreateBody,
  MachineUpdateBody,
  NameRef,
  MachineView,
  WolfItem,
  RejectRequestBody,
  Rev,
  SetFocusBody,
  WolfCreateBody,
  LocalKeyRemoveResult,
  LocalKeySetResult,
  LocalKeysList,
} from "./wire.js";

/** `K` keeps the literal kind so the client type can tell a stream (AsyncGenerator) from a JSON call (Promise). */
export interface Op<A, R, K extends "json" | "sse" = "json" | "sse"> {
  readonly method: string;
  readonly path: string;
  readonly kind: K;
  readonly _a?: A;
  readonly _r?: R;
}
/** GET /v1/kb/usage/:domain (hub only): per-entry read counters and section sums. 404 on a hub without the route, 503 `kb_unavailable` when counters are off. */
export interface KbUsageView {
  domain: string;
  map: number;
  search: number;
  entries: {
    id: string;
    title: string;
    sectionId: string | null;
    reads: number;
    reads30d: number;
    hits: number;
    first: number | null;
    last: number | null;
    lastHit: number | null;
    wolves: Record<string, number>;
    kinds: Record<string, number>;
    created: string | null;
    promoted: string | null;
    graduated: string | null;
    graduatedFrom: string | null;
  }[];
  sections: {
    id: string;
    title: string;
    parentId: string | null;
    entries: number;
    reads: number;
    reads30d: number;
    hits: number;
    neverRead: number;
    neverReadShare: number;
    lastRead: number | null;
    lastPromoted: string | null;
    lastGraduated: string | null;
  }[];
}
const op = <A, R>(method: string, path: string): Op<A, R, "json"> => ({ method, path, kind: "json" });
const sse = <A, R>(method: string, path: string): Op<A, R, "sse"> => ({ method, path, kind: "sse" });

/** Output type of a zod schema (zod is not a direct dependency of the SDK, so no `z.infer`). */
type I<S extends { _output: unknown }> = S["_output"];
type Page<T> = PageOf<T>;
/** The list query as a caller writes it: `limit` defaults to 100 on the wire, so it is optional here (the schema's output type would require it). */
type PQ = { limit?: number; cursor?: string };
type Id = { id: string };
type WolfName = { name: string };
type ConnectionReply = I<typeof ConnectionResponseSchema>;
type Ok = I<typeof AbortResponseSchema>;
/** What wolfd answers a card save: `{accepted: true}`. */
type Accepted = { accepted: true };
type KeyUsesMap = { uses: Record<string, Record<string, boolean>> };

export const ops = {
  health: {
    get: op<void, Health>("GET", "/healthz"),
  },
  identity: {
    pair: op<{ body: I<typeof PairRequestSchema> }, I<typeof PairResponseSchema>>("POST", "/v1/pair"),
    listTokens: op<{ query?: PQ } | void, Page<I<typeof DeviceSchema>>>("GET", "/v1/tokens"),
    revokeToken: op<{ path: Id }, I<typeof RevokeDeviceResponseSchema>>("DELETE", "/v1/tokens/:id"),
    mintPairingCode: op<{ body: I<typeof MintPairingCodeRequestSchema> }, I<typeof MintPairingCodeResponseSchema>>("POST", "/v1/tokens/pairing-codes"),
  },
  sendKeys: {
    list: op<{ query?: PQ } | void, Page<I<typeof SendKeySchema>>>("GET", "/v1/send-keys"),
    create: op<{ body: I<typeof CreateSendKeyBodySchema> }, I<typeof CreatedSendKeySchema>>("POST", "/v1/send-keys"),
    revoke: op<{ path: Id }, { ok: true }>("DELETE", "/v1/send-keys/:id"),
  },
  /** Local keys: served only by a wolfd started with `wolfpack up` (no hub). The UI half calls `localKeys.list()` then `localKeys.set({ path: { slot }, body: { key } })`. */
  localKeys: {
    list: op<void, LocalKeysList>("GET", "/v1/keys"),
    set: op<{ path: { slot: string }; body: { key?: string; uses?: Partial<Record<"chat" | "dictation" | "memory", boolean>> } }, LocalKeySetResult>(
      "PUT",
      "/v1/keys/:slot",
    ),
    remove: op<{ path: { slot: string } }, LocalKeyRemoveResult>("DELETE", "/v1/keys/:slot"),
  },
  machines: {
    list: op<void, PackRev & { machines: MachineView[] }>("GET", "/v1/machines"),
    get: op<{ path: Id }, PackEntry<"machine">>("GET", "/v1/machines/:id"),
    /** Owner. Pass the pack ETag as `ifMatch` (not needed on a hub with no pack yet). 409 when the machine exists. */
    create: op<{ body: MachineCreateBody }, PackEntry<"machine">>("POST", "/v1/machines"),
    /** Owner. 409 while a wolf is on the machine. */
    delete: op<{ path: Id }, PackRev & { deleted: string }>("DELETE", "/v1/machines/:id"),
    update: op<{ path: Id; body: MachineUpdateBody }, PackEntry<"machine">>("PATCH", "/v1/machines/:id"),
    command: op<{ path: Id; body: MachineCommandBody }, I<typeof CommandResponseSchema>>("POST", "/v1/machines/:id/commands"),
    keys: op<{ path: Id }, MachineKeys>("GET", "/v1/machines/:id/keys"),
    ackKey: op<{ path: Id; body: I<typeof MachineKeyAckBodySchema> }, Ok>("POST", "/v1/machines/:id/key/ack"),
  },
  connections: {
    list: op<{ path: WolfName }, ListConnectionsResponse>("GET", "/v1/wolves/:name/connections"),
    create: op<{ path: WolfName; body: CreateConnectionBody }, ConnectionReply>("POST", "/v1/wolves/:name/connections"),
    get: op<{ path: WolfName & Id; query?: PQ }, ConnectionDetailResponse>("GET", "/v1/wolves/:name/connections/:id"),
    replaceKey: op<{ path: WolfName & Id; body: ReplaceConnectionKeyBody }, ConnectionReply>("PUT", "/v1/wolves/:name/connections/:id/key"),
    disconnect: op<{ path: WolfName & Id; query?: { revokeAll?: "1" } }, ConnectionReply>("DELETE", "/v1/wolves/:name/connections/:id"),
    startSignIn: op<{ path: WolfName & Id; body: StartSignInBody }, ConnectionReply>("POST", "/v1/wolves/:name/connections/:id/sign-in"),
    finishSignIn: op<{ path: WolfName & Id; body: FinishSignInBody }, ConnectionReply>("POST", "/v1/wolves/:name/connections/:id/sign-in/finish"),
    signOut: op<{ path: WolfName & Id }, ConnectionReply>("POST", "/v1/wolves/:name/connections/:id/sign-out"),
    setRules: op<{ path: WolfName & Id; body: PutToolRulesBody }, Ok>("PUT", "/v1/wolves/:name/connections/:id/rules"),
    registerKey: op<{ path: WolfName; body: { publicKey: string } }, { fingerprint: string }>("PUT", "/v1/wolves/:name/connection-key"),
    changes: op<{ path: WolfName; query?: { google?: "1" } }, ListConnectionChangesResponse>("GET", "/v1/wolves/:name/connection-changes"),
    ackChange: op<{ path: WolfName & { changeId: string }; body: AckConnectionChangeBody }, Ok>("POST", "/v1/wolves/:name/connection-changes/:changeId/ack"),
    reportStatus: op<{ path: WolfName & Id; body: ConnectionStatusBody }, Ok>("PUT", "/v1/wolves/:name/connections/:id/status"),
    publishCatalogue: op<{ path: WolfName & Id; body: PublishCatalogueBody }, Ok>("PUT", "/v1/wolves/:name/connections/:id/catalogue"),
    rules: op<{ path: WolfName; query?: { include?: "ask"; google?: "1" } }, ConnectionRulesResponse>("GET", "/v1/wolves/:name/connection-rules"),
    fileAsk: op<{ path: WolfName; body: FileToolAskBody }, ToolAskResponse>("POST", "/v1/wolves/:name/tool-asks"),
    asks: op<{ path: WolfName }, ListToolAsksResponse>("GET", "/v1/wolves/:name/tool-asks"),
    claimAsk: op<{ path: WolfName & Id; body: ClaimToolAskBody }, ToolAskResponse>("POST", "/v1/wolves/:name/tool-asks/:id/claim"),
    reportAskResult: op<{ path: WolfName & Id; body: ToolAskResultBody }, ToolAskResponse>("POST", "/v1/wolves/:name/tool-asks/:id/result"),
  },
  googleClient: {
    get: op<void, GoogleClientStatus>("GET", "/v1/google-client"),
    save: op<{ body: PutGoogleClientBody }, GoogleClientStatus>("PUT", "/v1/google-client"),
    remove: op<void, GoogleClientStatus>("DELETE", "/v1/google-client"),
  },
  wolves: {
    list: op<{ query?: PQ } | void, Page<WolfItem>>("GET", "/v1/wolves"),
    create: op<{ body: WolfCreateBody }, PackEntry<"wolf">>("POST", "/v1/wolves"),
    delete: op<{ path: { name: string } }, PackRev & { deleted: string }>("DELETE", "/v1/wolves/:name"),
    /** Returns the PACK entry of the wolf (F5-4), not the wolf-host settings view (that is still GET /v1/wolves/:name/settings on the wolf host). */
    get: op<{ path: { name: string } }, PackEntry<"wolf">>("GET", "/v1/wolves/:name"),
    update: op<{ path: { name: string }; body: Record<string, unknown> }, PackEntry<"wolf">>("PATCH", "/v1/wolves/:name"),
    retire: op<{ path: { name: string }; body?: { reassignTo?: string } }, PackEntry<"wolf"> & { reassigned: string[]; released: string[] }>(
      "POST",
      "/v1/wolves/:name/retire",
    ),
    restart: op<{ path: { name: string } }, I<typeof RestartResponseSchema>>("POST", "/v1/wolves/:name/settings/restart"),
    /** The wolf-host settings view; the How it works page reads tierModels and tierProviders from it. */
    settingsView: op<{ path: { name: string } }, I<typeof WolfSettingsViewSchema>>("GET", "/v1/wolves/:name/settings"),
    /** Edits wolf.yaml: pass the view's etag as `ifMatch`. The answer is the new view (`restartNeeded` true). */
    updateSettings: op<{ path: { name: string }; body: I<typeof PutWolfSettingsBodySchema> }, I<typeof WolfSettingsViewSchema>>(
      "PUT",
      "/v1/wolves/:name/settings",
    ),
    revealSetting: op<{ path: { name: string }; body: I<typeof RevealBodySchema> }, I<typeof RevealResponseSchema>>("POST", "/v1/wolves/:name/settings/reveal"),
    systemMaps: op<{ path: { name: string } }, I<typeof ListSystemMapsResponseSchema>>("GET", "/v1/wolves/:name/system-maps"),
    listPrompts: op<{ path: { name: string } }, I<typeof ListPromptsResponseSchema>>("GET", "/v1/wolves/:name/prompts"),
    /** The wolf route wants the prompt's current etag as If-Match (409 conflict when it moved): pass it as `ifMatch`. */
    putPrompts: op<{ path: { name: string; id: string }; body: I<typeof PutPromptBodySchema> }, I<typeof PromptViewSchema>>(
      "PUT",
      "/v1/wolves/:name/prompts/:id",
    ),
    /** The wolf's own skills (`<den>/skills`). */
    listSkills: op<{ path: { name: string } }, I<typeof ListSkillsResponseSchema>>("GET", "/v1/wolves/:name/skills"),
    getSkill: op<{ path: { name: string; id: string } }, I<typeof SkillViewSchema>>("GET", "/v1/wolves/:name/skills/:id"),
    /** Owner. Create with `ifNoneMatch: "*"`, edit with the skill's etag as `ifMatch`. */
    putSkill: op<{ path: { name: string; id: string }; body: I<typeof PutSkillBodySchema> }, I<typeof SkillViewSchema>>("PUT", "/v1/wolves/:name/skills/:id"),
    /** Owner. Pass the skill's etag as `ifMatch`. */
    deleteSkill: op<{ path: { name: string; id: string } }, I<typeof DeleteSkillResponseSchema>>("DELETE", "/v1/wolves/:name/skills/:id"),
    /** Session store size per thread type (wolf host). */
    sessionSizes: op<{ path: { name: string } }, SessionSizes>("GET", "/v1/wolves/:name/session-sizes"),
    /** Every pending card of the wolf (wolf host). */
    listCards: op<{ path: { name: string } }, { cards: PendingCard[] }>("GET", "/v1/wolves/:name/cards"),
    /** The wolf's activity: thread status and card changes, resuming after a drop; a stale cursor is answered with `resync`. */
    activity: sse<{ path: { name: string } }, WolfEvent>("GET", "/v1/wolves/:name/activity"),
    /** The wolf's own memory status, straight from wolfd `/memory`. The hub's `memory.status` (`/memory/status`) is the same data via the hub. */
    memoryStatus: op<{ path: { name: string }; query?: { thread?: string } }, I<typeof MemoryStatusSchema>>("GET", "/v1/wolves/:name/memory"),
    /** The wolf's memory events (live only, no replay). */
    memoryEvents: sse<{ path: { name: string } }, MemoryEvent>("GET", "/v1/wolves/:name/events"),
    /** The wolf-host KB graph; `domain`, `archivedWork` and `denTopics` narrow it. */
    kbGraph: op<{ path: { name: string }; query?: { domain?: string; archivedWork?: "1"; denTopics?: "1" } }, KbGraph>("GET", "/v1/wolves/:name/kb/graph"),
    /** The wolf-host graduation job (the hub's `work.*Graduation` ops go to the hub's own route): start the preview, then poll `graduationStatus`. */
    graduationPreview: op<{ path: { name: string; id: string } }, GraduationJob>("POST", "/v1/wolves/:name/work/:id/graduate/preview"),
    graduationConfirm: op<{ path: { name: string; id: string }; body: I<typeof GraduationConfirmBodySchema> }, GraduationJob>(
      "POST",
      "/v1/wolves/:name/work/:id/graduate/confirm",
    ),
    graduationStatus: op<{ path: { name: string; id: string } }, GraduationStatus>("GET", "/v1/wolves/:name/work/:id/graduate/status"),
    graduationObservations: op<{ path: { name: string; id: string } }, GraduationObservations>("GET", "/v1/wolves/:name/work/:id/graduate/observations"),
    /** A work item's Record as the wolf host holds it. */
    workRecord: op<{ path: { name: string; id: string } }, WorkRecordResponse>("GET", "/v1/wolves/:name/work/:id/record"),
    kbEntry: op<{ path: { name: string; id: string } }, KbEntryDetail>("GET", "/v1/wolves/:name/kb/entries/:id"),
    /** Resets the prompt to its built-in text; the answer is the view. Pass the prompt's etag as `ifMatch`. */
    resetPrompt: op<{ path: { name: string; id: string } }, I<typeof PromptViewSchema>>("DELETE", "/v1/wolves/:name/prompts/:id"),
  },
  workspaces: {
    list: op<{ query?: PQ } | void, Page<I<typeof WorkspaceSummarySchema>>>("GET", "/v1/workspaces"),
    /** Owner. Creates the registry entry, its KB folder and the default shape (the old POST /v1/registry/domains is gone). */
    create: op<{ body: WorkspaceCreateBody }, I<typeof WorkspaceViewSchema>>("POST", "/v1/workspaces"),
    get: op<{ path: Id }, I<typeof WorkspaceViewSchema>>("GET", "/v1/workspaces/:id"),
    update: op<{ path: Id; body: WorkspaceUpdateBody }, I<typeof WorkspaceViewSchema>>("PATCH", "/v1/workspaces/:id"),
    /** Owner. 409 `conflict` while a wolf still subscribes; the KB folder stays. */
    delete: op<{ path: Id }, I<typeof WorkspaceDeleteResponseSchema>>("DELETE", "/v1/workspaces/:id"),
    /** A `workspace push`: 409 `conflict` when `basedOnRevision` is stale, `invalid_request` when the shape is invalid. */
    putShape: op<{ path: Id; body: WorkspaceShapePutBody }, I<typeof WorkspaceShapePutResponseSchema>>("PUT", "/v1/workspaces/:id/shape"),
    /** The branch tree of a git workspace (home, feature branches, task worktrees), relayed to the wolf hosting it. 404 for a folder workspace. */
    branches: op<{ path: Id }, I<typeof WorkspaceBranchesSchema>>("GET", "/v1/workspaces/:id/branches"),
    /** Hub-held instructions and standards (0119). `name` is `instructions` or a lower-case standard name. Writes are owner only; a stale `basedOnRevision` is 409 `conflict`. */
    instructionsList: op<{ path: Id; query?: { text?: "1" } }, I<typeof WorkspaceInstructionsManifestSchema>>("GET", "/v1/workspaces/:id/instructions"),
    instructionsGet: op<{ path: Id & { name: string } }, I<typeof WorkspaceDocSchema>>("GET", "/v1/workspaces/:id/instructions/:name"),
    instructionsPut: op<{ path: Id & { name: string }; body: WorkspaceDocPutBody }, I<typeof WorkspaceDocPutResponseSchema>>(
      "PUT",
      "/v1/workspaces/:id/instructions/:name",
    ),
    instructionsDelete: op<{ path: Id & { name: string }; query: { basedOnRevision: number } }, I<typeof WorkspaceDocPutResponseSchema>>(
      "DELETE",
      "/v1/workspaces/:id/instructions/:name",
    ),
    instructionsRevisions: op<{ path: Id & { name: string } }, I<typeof WorkspaceDocRevisionsSchema>>("GET", "/v1/workspaces/:id/instructions/:name/revisions"),
  },
  /** Workspace API (wolfd): live change sets, branch tree, file text and the event stream, relayed to the wolf. Read-only. */
  workspaceApi: {
    tree: op<{ path: { name: string }; query: { root: string; fresh?: "1"; repo?: string; workspace?: string } }, I<typeof WorkspaceTreeResponseSchema>>(
      "GET",
      "/v1/wolves/:name/workspace/tree",
    ),
    changes: op<{ path: Id; query?: { workspace?: string } }, I<typeof ThreadChangesResponseSchema>>("GET", "/v1/threads/:id/changes"),
    changeSet: op<{ path: { id: string; setId: string } }, I<typeof ThreadChangeSetResponseSchema>>("GET", "/v1/threads/:id/changes/:setId"),
    diff: op<{ path: { name: string }; query: { set: string; path: string } }, I<typeof WorkspaceDiffResponseSchema>>("GET", "/v1/wolves/:name/workspace/diff"),
    baseDiff: op<{ path: { name: string }; query: { set: string } }, I<typeof WorkspaceBaseDiffResponseSchema>>("GET", "/v1/wolves/:name/workspace/base-diff"),
    listing: op<{ path: { name: string }; query: { root: string; dir?: string } }, I<typeof WorkspaceListingResponseSchema>>(
      "GET",
      "/v1/wolves/:name/workspace/listing",
    ),
    /** 403 `forbidden` with `details.reason: "denied"` for secret-like paths. */
    file: op<{ path: { name: string }; query: { root: string; path: string; max?: string } }, I<typeof WorkspaceFileResponseSchema>>(
      "GET",
      "/v1/wolves/:name/workspace/file",
    ),
    events: sse<{ path: { name: string } }, WorkspaceEvent>("GET", "/v1/wolves/:name/workspace/events"),
    cleanupPlan: op<{ path: { name: string }; query?: { repo?: string }; body: WorkspaceCleanupPlanBody }, I<typeof WorkspaceCleanupPlanResponseSchema>>(
      "POST",
      "/v1/wolves/:name/workspace/cleanup/plan",
    ),
    cleanupApply: op<{ path: { name: string }; query?: { repo?: string }; body: WorkspaceCleanupApplyBody }, I<typeof WorkspaceCleanupApplyResponseSchema>>(
      "POST",
      "/v1/wolves/:name/workspace/cleanup/apply",
    ),
    rebuildPlan: op<{ path: { name: string }; query?: { repo?: string }; body: WorkspaceRebuildPlanBody }, I<typeof WorkspaceRebuildPlanResponseSchema>>(
      "POST",
      "/v1/wolves/:name/workspace/rebuild/plan",
    ),
    rebuild: op<{ path: { name: string }; query?: { repo?: string }; body: WorkspaceRebuildBody }, I<typeof WorkspaceRebuildStartResponseSchema>>(
      "POST",
      "/v1/wolves/:name/workspace/rebuild",
    ),
    rebuildJob: op<{ path: { name: string; jobId: string } }, I<typeof WorkspaceRebuildJobSchema>>("GET", "/v1/wolves/:name/workspace/rebuild/:jobId"),
    rebuildAbort: op<{ path: { name: string; jobId: string } }, I<typeof WorkspaceRebuildAbortResponseSchema>>(
      "DELETE",
      "/v1/wolves/:name/workspace/rebuild/:jobId",
    ),
  },
  work: {
    list: op<
      {
        query?: PQ & { workspace?: string; stage?: string; assignee?: string; partOf?: string; fields?: "summary"; archived?: "0" | "1"; ids?: string };
      } | void,
      Page<I<typeof WorkListItemSchema>>
    >("GET", "/v1/work"),
    create: op<{ body: I<typeof CreateWorkRequestSchema> | I<typeof CreateWorkRequestSchema>[] }, I<typeof WorkItemResponseSchema>>("POST", "/v1/work"),
    patchBatch: op<{ body: I<typeof BatchPatchRequestSchema> }, I<typeof BatchPatchResponseSchema>>("PATCH", "/v1/work"),
    get: op<{ path: Id }, I<typeof WorkItemResponseSchema>>("GET", "/v1/work/:id"),
    update: op<{ path: Id; body: I<typeof SinglePatchWorkOpSchema> }, I<typeof WorkItemResponseSchema>>("PATCH", "/v1/work/:id"),
    delete: op<{ path: Id }, I<typeof DeleteWorkResponseSchema>>("DELETE", "/v1/work/:id"),
    getRecord: op<{ path: Id; query?: PQ }, I<typeof WorkRecordResponseSchema>>("GET", "/v1/work/:id/record"),
    appendRecord: op<{ path: Id; body: I<typeof RecordAppendBodySchema> }, I<typeof RecordAppendResponseSchema>>("POST", "/v1/work/:id/record"),
    observations: op<{ path: Id }, I<typeof WorkObservationsResponseSchema>>("GET", "/v1/work/:id/observations"),
    postObservations: op<{ path: Id; query?: { wolf?: string }; body: I<typeof PostWorkObservationsBodySchema> }, I<typeof PostWorkObservationsResponseSchema>>(
      "POST",
      "/v1/work/:id/observations",
    ),
    /** A wolf's loop run result to the hub (work-wolfpack-lTlf2Is); assignee wolf only. */
    postLoopRunResult: op<{ path: Id & { runId: string }; body: I<typeof LoopRunResultBodySchema> }, { ok: true }>(
      "POST",
      "/v1/work/:id/loop/runs/:runId/result",
    ),
    /** The Loops view's list: every readable loop with its prompt, next run, current run and 7-day counts. */
    listLoops: op<{ query?: { domain?: string; enabled?: "0" | "1" } }, I<typeof LoopsResponseSchema>>("GET", "/v1/loops"),
    listLoopRuns: op<{ path: Id; query?: { limit?: number } }, { items: I<typeof LoopRunSchema>[]; next: string | null }>("GET", "/v1/work/:id/loop/runs"),
    /** Run a loop now; owner only (work-wolfpack-kb6NIjj). */
    postLoopRunNow: op<{ path: Id }, I<typeof LoopRunSchema>>("POST", "/v1/work/:id/loop/run"),
    /** Draft a loop's prompt and settings with a wolf; owner only, saves nothing (work-wolfpack-z13FpiK). */
    postLoopDraft: op<{ body: I<typeof LoopDraftBodySchema> }, I<typeof LoopDraftResponseSchema>>("POST", "/v1/loops/draft"),
    /** Dismiss a loop's needs-you item; owner only. */
    clearLoopAttention: op<{ path: Id }, I<typeof LoopAttentionClearResponseSchema>>("POST", "/v1/work/:id/loop/attention/clear"),
    flushObservations: op<{ path: Id }, I<typeof FlushWorkObservationsResponseSchema>>("POST", "/v1/work/:id/observations/flush"),
    hold: op<{ path: Id }, I<typeof WorkItemResponseSchema>>("PUT", "/v1/work/:id/hold"),
    unhold: op<{ path: Id }, I<typeof WorkItemResponseSchema>>("DELETE", "/v1/work/:id/hold"),
    /** Owner only: graduate now with the stored preview (F7-9). */
    graduate: op<{ path: Id }, I<typeof GraduationStatusSchema>>("POST", "/v1/work/:id/graduation"),
    /** Start the graduation job: 202 with the job id; poll `graduationStatus`. */
    previewGraduation: op<{ path: Id; body?: I<typeof GraduationPreviewBodySchema> }, I<typeof GraduationStartSchema>>(
      "POST",
      "/v1/work/:id/graduation/preview",
    ),
    graduationObservations: op<{ path: Id }, I<typeof GraduationObservationsSchema>>("GET", "/v1/work/:id/graduation/observations"),
    graduationStatus: op<{ path: Id }, I<typeof GraduationStatusSchema>>("GET", "/v1/work/:id/graduation"),
    confirmGraduation: op<{ path: Id; body: I<typeof GraduationConfirmBodySchema> }, I<typeof GraduationStatusSchema>>(
      "POST",
      "/v1/work/:id/graduation/confirm",
    ),
    /** Owner only: send the set and archive at once (work-wolfpack-7RBM8p3); `via` records where the owner approved. */
    graduateDirect: op<{ path: Id; body: I<typeof DirectGraduateBodySchema> }, I<typeof DirectGraduateResponseSchema>>("POST", "/v1/work/:id/graduate-direct"),
    /** File an owner-approval request (archive, graduate, reassign): files only, never acts on the item. A repeat is 409 with `details.requestId`. */
    fileRequest: op<{ path: Id; body: I<typeof CreateApprovalRequestBodySchema> }, I<typeof ApprovalResponseSchema>>("POST", "/v1/work/:id/requests"),
    listRequests: op<{ query?: PQ & { include?: "message" | "tool_call" } } | void, I<typeof ApprovalListResponseSchema>>("GET", "/v1/work/requests"),
    getRequest: op<{ path: { rid: string } }, I<typeof ApprovalResponseSchema>>("GET", "/v1/work/requests/:rid"),
    /** Owner only: decide many requests in one call; each id answers on its own (ok, or its error). */
    decideRequests: op<{ body: I<typeof DecideRequestsBodySchema> }, I<typeof DecideRequestsResponseSchema>>("POST", "/v1/work/requests/decide"),
    approveRequest: op<{ path: { rid: string } }, I<typeof ApprovalResponseSchema>>("POST", "/v1/work/requests/:rid/approve"),
    rejectRequest: op<{ path: { rid: string }; body: RejectRequestBody }, I<typeof ApprovalResponseSchema>>("POST", "/v1/work/requests/:rid/reject"),
  },
  messages: {
    post: op<{ path: { name: string }; body: I<typeof CreateWolfMessageBodySchema> }, I<typeof WolfMessageResponseSchema>>("POST", "/v1/wolves/:name/messages"),
    list: op<{ query?: PQ & { wolf?: string; status?: string } } | void, I<typeof WolfMessageListResponseSchema>>("GET", "/v1/messages"),
    send: op<{ path: Id }, I<typeof WolfMessageResponseSchema>>("POST", "/v1/messages/:id/send"),
    decline: op<{ path: Id; body: I<typeof DeclineWolfMessageBodySchema> }, I<typeof WolfMessageResponseSchema>>("POST", "/v1/messages/:id/decline"),
    promote: op<{ path: Id }, I<typeof PromoteWolfMessageResponseSchema>>("POST", "/v1/messages/:id/promote"),
  },
  threads: {
    list: op<{ query?: PQ & { wolf?: string; all?: "0" | "1"; archived?: "0" | "1"; failed?: "0" | "1" } } | void, Page<I<typeof AnyThreadSummarySchema>>>(
      "GET",
      "/v1/threads",
    ),
    create: op<{ body: I<typeof CreateThreadBodyVariantsSchema> & { wolf: string } }, I<typeof ThreadSummarySchema>>("POST", "/v1/threads"),
    get: op<{ path: Id; query?: { limit?: number; before?: string } }, I<typeof ThreadDetailSchema>>("GET", "/v1/threads/:id"),
    update: op<{ path: Id; body: I<typeof ThreadPatchSchema> }, I<typeof ThreadSummarySchema>>("PATCH", "/v1/threads/:id"),
    delete: op<{ path: Id }, I<typeof RemoveThreadResponseSchema>>("DELETE", "/v1/threads/:id"),
    getModel: op<{ path: Id }, I<typeof ThreadModelSchema>>("GET", "/v1/threads/:id/model"),
    setModel: op<{ path: Id; body: I<typeof ThreadModelSchema> }, I<typeof ThreadModelSchema>>("PUT", "/v1/threads/:id/model"),
    getFocus: op<{ path: Id }, Focus>("GET", "/v1/threads/:id/focus"),
    setFocus: op<{ path: Id; body: SetFocusBody }, Focus>("PUT", "/v1/threads/:id/focus"),
    clearFocus: op<{ path: Id }, Focus>("DELETE", "/v1/threads/:id/focus"),
    compact: op<{ path: Id; body: I<typeof CompactBodySchema> }, I<typeof CompactAckSchema>>("POST", "/v1/threads/:id/compact"),
    freshStart: op<{ path: Id; body: I<typeof FreshStartBodySchema> }, I<typeof FreshStartAckSchema>>("POST", "/v1/threads/:id/fresh-start"),
    freshStartPage: op<{ path: Id; body: I<typeof FreshStartPageBodySchema> }, I<typeof FreshStartAckSchema>>("POST", "/v1/threads/:id/fresh-start/page"),
    abort: op<{ path: Id; body?: Record<string, never> }, Ok>("POST", "/v1/threads/:id/abort"),
    submit: op<{ path: Id; body: Omit<I<typeof SubmitRequestSchema>, "threadId"> & { threadId?: string } }, I<typeof SubmitAckSchema>>(
      "POST",
      "/v1/threads/:id/submit",
    ),
    /** Withdraw a still-queued submission (the submit ack's messageId). 409 `conflict` once it was taken; 404 unknown. */
    withdrawSubmission: op<{ path: { id: string; messageId: string } }, Ok>("DELETE", "/v1/threads/:id/submissions/:messageId"),
    answerCard: op<{ path: { id: string; callId: string }; body: Omit<I<typeof AnswerCardRequestSchema>, "threadId" | "callId"> }, I<typeof SubmitAckSchema>>(
      "POST",
      "/v1/threads/:id/cards/:callId/answer",
    ),
    skipCard: op<{ path: { id: string; callId: string }; body?: Omit<I<typeof SkipCardRequestSchema>, "threadId" | "callId"> }, I<typeof SubmitAckSchema>>(
      "POST",
      "/v1/threads/:id/cards/:callId/skip",
    ),
    /** The ask session of a paged card: reached page, saved page answers, bound-text drafts and the note, kept on the wolf. */
    getCard: op<{ path: { id: string; callId: string } }, I<typeof PendingCardSchema>>("GET", "/v1/threads/:id/cards/:callId"),
    /** Save one page as a draft (Next / Back); nothing reaches the agent. 409 while a submit is in flight or the pages were revised (`stepsKey`). */
    saveCardPage: op<{ path: { id: string; callId: string; page: string }; body: I<typeof SaveCardPageBodySchema> }, Accepted>(
      "PUT",
      "/v1/threads/:id/cards/:callId/pages/:page/draft",
    ),
    /** The owner's note on a paged card; an empty note clears it. */
    putCardNote: op<{ path: { id: string; callId: string }; body: I<typeof CardNoteBodySchema> }, Accepted>("PUT", "/v1/threads/:id/cards/:callId/note"),
    /** Submit every page's saved answers once; the ack is the next turn's. */
    submitCard: op<{ path: { id: string; callId: string }; body?: I<typeof SubmitCardBodySchema> }, I<typeof SubmitAckSchema>>(
      "POST",
      "/v1/threads/:id/cards/:callId/submit",
    ),
    /** Hold typed text or images as the free-text / Other answer of one question. */
    bindCardText: op<{ path: { id: string; callId: string; qid: string }; body: I<typeof BindCardTextBodySchema> }, Accepted>(
      "POST",
      "/v1/threads/:id/cards/:callId/questions/:qid/text",
    ),
    stream: sse<{ path: Id; query?: { since?: string; limit?: number } }, I<typeof ThreadEventSchema>>("GET", "/v1/threads/:id/stream"),
    children: op<{ path: Id; query?: PQ & { all?: "0" | "1" } }, Page<SubagentSummary>>("GET", "/v1/threads/:id/children"),
    /** A subagent thread's ledger: hand-offs between parent, child and operator, oldest first. 404 for a thread that is not a subagent. */
    ledger: op<{ path: Id }, I<typeof LedgerResponseSchema>>("GET", "/v1/threads/:id/ledger"),
    context: op<{ path: Id }, I<typeof ThreadContextSchema>>("GET", "/v1/threads/:id/context"),
    /** The thread's token and cost totals from the usage ledger; `partial` when older ledger rows were left out. */
    cost: op<{ path: Id }, I<typeof ThreadCostSchema>>("GET", "/v1/threads/:id/cost"),
    costSplit: op<{ path: Id }, I<typeof ThreadCostSplitSchema>>("GET", "/v1/threads/:id/cost-split"),
    /** The thread page git row: branch, base, ahead/behind, dirty + changed count, last commit; `{worktree: null}` without a git workspace. */
    git: op<{ path: Id }, I<typeof ThreadGitSchema>>("GET", "/v1/threads/:id/git"),
    /** The thread's settings (tier, model, workspace) as wolfd answers them. */
    settings: op<{ path: Id }, ThreadSettingsResponse>("GET", "/v1/threads/:id/settings"),
    /** Hides the thread from the default list; the transcript stays readable. Idempotent. */
    archive: op<{ path: Id; body?: Record<string, never> }, ArchiveThreadResponse>("POST", "/v1/threads/:id/archive"),
    workspaceStatus: op<{ path: Id }, WorkspaceStatus>("GET", "/v1/threads/:id/workspace/status"),
  },
  pack: {
    get: op<void, PackDoc>("GET", "/v1/pack"),
    put: op<{ body: PackPutBody }, PackDoc>("PUT", "/v1/pack"),
    /** Every link graded ok/degraded/down from the hub's presence store. */
    health: op<void, I<typeof PackHealthSchema>>("GET", "/v1/pack/health"),
    patch: op<{ body: PackPatchBody }, PackDoc>("PATCH", "/v1/pack"),
    /** Skills every wolf of the pack gets. Writes are owner only; a stale `basedOnRevision` is 409 `conflict`. */
    skillsList: op<{ query?: { text?: "1" } } | void, I<typeof PackSkillListSchema>>("GET", "/v1/pack/skills"),
    skillsGet: op<{ path: Id }, I<typeof WorkspaceDocSchema>>("GET", "/v1/pack/skills/:id"),
    skillsPut: op<{ path: Id; body: WorkspaceDocPutBody }, I<typeof WorkspaceDocPutResponseSchema>>("PUT", "/v1/pack/skills/:id"),
    skillsDelete: op<{ path: Id; query: { basedOnRevision: number } }, I<typeof WorkspaceDocPutResponseSchema>>("DELETE", "/v1/pack/skills/:id"),
    skillsRevisions: op<{ path: Id }, I<typeof WorkspaceDocRevisionsSchema>>("GET", "/v1/pack/skills/:id/revisions"),
    /** The pack-wide "Use for" ticks per provider; absent = on. */
    keyUses: op<void, KeyUsesMap>("GET", "/v1/pack/key-uses"),
    /** Owner. Merges `uses` over one provider's ticks and relays them to the machines. */
    setKeyUses: op<{ body: { provider: string; uses: Record<string, boolean> } }, KeyUsesMap & { ok: true; machines: Record<string, boolean> }>(
      "PUT",
      "/v1/pack/key-uses",
    ),
  },
  models: {
    /** The hub's model catalog: provider, id, label and more per model. */
    list: op<{ query?: I<typeof ModelCatalogQuerySchema> } | void, I<typeof ModelCatalogSchema>>("GET", "/v1/models"),
  },
  needsYou: {
    /** What waits for the owner: pending cards, approvals and conflict cards, oldest first. `stale` lists wolves the hub could not read. */
    list: op<{ query?: { limit?: number; cursor?: string; include?: "message" | "tool_call" } }, I<typeof NeedsYouSchema>>("GET", "/v1/needs-you"),
  },
  presence: {
    get: op<void, I<typeof PresenceResponseSchema>>("GET", "/v1/presence"),
    setConsole: op<{ path: Id; body?: ConsolePresenceBody }, Ok>("PUT", "/v1/presence/consoles/:id"),
    loadHistory: op<void, I<typeof LoadHistoryResponseSchema>>("GET", "/v1/presence/load-history"),
    /** Renews this console's live-load watch lease (204). Pass `watchId` in the call options for a lease per tab. 404/405: an old hub. */
    watch: op<void, undefined>("PUT", "/v1/presence/watch"),
    unwatch: op<void, undefined>("DELETE", "/v1/presence/watch"),
  },
  push: {
    status: op<void, I<typeof PushStatusSchema>>("GET", "/v1/push"),
    subscribe: op<{ body: I<typeof PushSubscriptionBodySchema> }, undefined>("PUT", "/v1/push/subscription"),
    unsubscribe: op<void, undefined>("DELETE", "/v1/push/subscription"),
    active: op<void, undefined>("POST", "/v1/push/active"),
  },
  graph: {
    get: op<{ query?: { workspace?: string } } | void, PackGraph>("GET", "/v1/graph"),
    positions: op<void, I<typeof GraphPositionsResponseSchema>>("GET", "/v1/graph/positions"),
    putPositions: op<{ body: I<typeof GraphPositionsBodySchema> }, I<typeof GraphPositionsAckSchema>>("PUT", "/v1/graph/positions"),
  },
  // activity (work-wolfpack-Oc7PlBj): one contiguous block
  activity: {
    presence: op<void, I<typeof PresenceSnapshotSchema>>("GET", "/v1/activity/presence"),
    history: op<{ query?: ActivityHistoryQuery } | void, I<typeof ActivityHistoryPageSchema>>("GET", "/v1/activity/history"),
    /** A wolf's live-map events (`{v: 1, events}`); the hub answers 202 with how many it kept. */
    publish: op<{ body: ActivityBatch }, ActivityIngestResponse>("POST", "/v1/activity"),
  },
  kb: {
    getEntry: op<{ path: Id }, I<typeof KbEntryDetailSchema>>("GET", "/v1/kb/entries/:id"),
    usage: op<{ path: { domain: string } }, KbUsageView>("GET", "/v1/kb/usage/:domain"),
    graph: op<{ query?: { domain?: string } } | void, I<typeof KbGraphSchema>>("GET", "/v1/kb/graph"),
    listCommits: op<{ query?: PQ & { domain?: string } } | void, Page<KbCommitRef>>("GET", "/v1/kb/commits"),
    match: op<{ body: KbMatchBody }, KbMatchResult>("POST", "/v1/kb/match"),
    search: op<{ body: KbSearchBody }, KbSearchResponse>("POST", "/v1/kb/search"),
    activity: op<{ query?: PQ & { domain?: string; since?: string } } | void, I<typeof KbActivityResponseSchema>>("GET", "/v1/kb/activity"),
    retire: op<{ body: I<typeof KbRetireRequestSchema> }, I<typeof KbManageResponseSchema>>("POST", "/v1/kb/entries/retire"),
    move: op<{ body: I<typeof KbMoveRequestSchema> }, I<typeof KbManageResponseSchema>>("POST", "/v1/kb/entries/move"),
    delete: op<{ body: I<typeof KbDeleteRequestSchema> }, I<typeof KbManageResponseSchema>>("POST", "/v1/kb/entries/delete"),
    restore: op<{ body: I<typeof KbRestoreRequestSchema> }, I<typeof KbManageResponseSchema>>("POST", "/v1/kb/entries/restore"),
    history: op<{ path: Id }, I<typeof KbHistoryResponseSchema>>("GET", "/v1/kb/entries/:id/history"),
    getSettings: op<void, I<typeof KbSettingsViewSchema>>("GET", "/v1/kb/settings"),
    updateSettings: op<{ body: I<typeof KbSettingsPatchSchema> }, I<typeof KbSettingsViewSchema>>("PATCH", "/v1/kb/settings"),
    curationPlan: op<void, I<typeof KbCurationPlanSchema>>("GET", "/v1/kb/curation/plan"),
    listDomains: op<{ query?: PQ } | void, Page<NameRef>>("GET", "/v1/kb/domains"),
  },
  contributions: {
    create: op<{ body: ContributionBody }, { id: string }>("POST", "/v1/contributions"),
    list: op<{ query?: PQ & { workspace?: string } } | void, Page<ContributionRef>>("GET", "/v1/contributions"),
  },
  memory: {
    /** Memory status via the hub (`/memory/status`). `wolves.memoryStatus` is the wolfd `/memory` route for the same data. */
    status: op<{ path: { name: string }; query?: { thread?: string } }, I<typeof MemoryStatusSchema>>("GET", "/v1/wolves/:name/memory/status"),
    topics: op<{ path: { name: string }; query?: PQ }, I<typeof MemoryTopicsSchema>>("GET", "/v1/wolves/:name/memory/topics"),
    observations: op<{ path: { name: string }; query?: PQ }, I<typeof MemoryObservationsSchema>>("GET", "/v1/wolves/:name/memory/observations"),
    settings: op<{ path: { name: string } }, I<typeof MemorySettingsViewSchema>>("GET", "/v1/wolves/:name/memory/settings"),
    updateSettings: op<{ path: { name: string }; body: I<typeof MemorySettingsPatchSchema> }, I<typeof MemorySettingsUpdateSchema>>(
      "PATCH",
      "/v1/wolves/:name/memory/settings",
    ),
    plan: op<{ path: { name: string }; query?: PQ }, I<typeof MemoryPlanSchema>>("GET", "/v1/wolves/:name/memory/plan"),
    consolidate: op<{ path: { name: string } }, I<typeof ConsolidateAnswerSchema>>("POST", "/v1/wolves/:name/memory/consolidate"),
    promote: op<{ path: { name: string }; body: I<typeof PromoteBodySchema> }, I<typeof PromoteResponseSchema>>("POST", "/v1/wolves/:name/memory/promote"),
    getTopic: op<{ path: { name: string; id: string }; query?: { scope?: "den" | "session" } }, I<typeof MemoryTopicSchema>>(
      "GET",
      "/v1/wolves/:name/memory/topics/:id",
    ),
    keepLocal: op<{ path: { name: string; id: string }; body: I<typeof KeepLocalBodySchema> }, I<typeof KeepLocalResponseSchema>>(
      "PUT",
      "/v1/wolves/:name/memory/topics/:id/keep-local",
    ),
    tree: op<{ path: { name: string } }, I<typeof MemoryTreeSchema>>("GET", "/v1/wolves/:name/memory/tree"),
    nodeObservations: op<{ path: { name: string; workId: string }; query?: { limit?: number } }, I<typeof MemoryNodeObservationsSchema>>(
      "GET",
      "/v1/wolves/:name/memory/tree/:workId",
    ),
  },
  usage: {
    list: op<{ query?: PQ & UsageFilterQuery } | void, Page<UsageRow>>("GET", "/v1/usage"),
    stats: op<{ query: UsageFilterQuery & { by: UsageStats["by"] } }, UsageStats>("GET", "/v1/usage/stats"),
    record: op<{ body: UsageRecordBody }, { rows: number; replaced: boolean }>("POST", "/v1/usage"),
    limits: op<void, I<typeof LimitsViewSchema>>("GET", "/v1/limits"),
    recordLimits: op<{ body: I<typeof LimitsPostBodySchema> }, I<typeof LimitsPostAckSchema>>("POST", "/v1/limits"),
  },
  events: {
    /** Typed events, resuming after a drop; today's hub emits its legacy event shapes (HubEvent), so both are in the type. */
    stream: sse<{ query?: EventsQueryIn } | void, V1Event | HubEvent>("GET", "/v1/events"),
  },
  settings: {
    get: op<void, I<typeof HubSettingsSchema>>("GET", "/v1/settings"),
  },
  prefs: {
    get: op<{ path: { key: string } }, I<typeof PrefResponseSchema>>("GET", "/v1/prefs/:key"),
    put: op<{ path: { key: string }; body: I<typeof PrefBodySchema> }, I<typeof PrefResponseSchema>>("PUT", "/v1/prefs/:key"),
  },
  stt: {
    token: op<void, { token: string }>("POST", "/v1/stt/token"),
  },
  updates: {
    get: op<void, I<typeof UpdatesViewSchema>>("GET", "/v1/updates"),
    /** Release notes of one release, fetched by the hub; `status: "unavailable"` when GitHub did not answer. */
    notes: op<{ query: I<typeof UpdateNotesQuerySchema> }, I<typeof UpdateNotesSchema>>("GET", "/v1/updates/notes"),
  },
  /** Owner-only hub maintenance (decision 0003); the CLI calls these. */
  maintenance: {
    kbRetire: op<{ body: I<typeof MaintenanceKbRetireBodySchema> }, I<typeof MaintenanceKbRetireResponseSchema>>("POST", "/v1/hub/maintenance/kb-retire"),
    rebuild: op<{ body: I<typeof MaintenanceRebuildBodySchema> }, I<typeof MaintenanceRebuildResponseSchema>>("POST", "/v1/hub/maintenance/rebuild"),
  },
  /** Workspace checkouts machines reported, each with its host link presence. */
  registry: {
    instances: op<void, I<typeof RegistryInstancesResponseSchema>>("GET", "/v1/registry/instances"),
  },
  /** No JSON ops: attachments go per thread, as raw bytes (client.ts adds `uploadToThread` and `bytes`; the hub relays /v1/threads/:id/attachments). */
  attachments: {},
} as const;
