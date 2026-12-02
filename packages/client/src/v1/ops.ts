/**
 * The route -> method registry for the core systems: ONE entry per /v1 route (`op(method, path)`), grouped by namespace. The client
 * (client.ts) is built from this object, and the coverage test walks it against V1_ROUTES. Naming: `client.<namespace>.<verb>`;
 * CRUD verbs are list / get / create / update / delete, anything else is named for what it does.
 *
 * Types come from the protocol schemas (`I<typeof XSchema>`); the few minimal-shape routes protocol does not export live in wire.ts.
 */
import type {
  AnswerCardRequestSchema, BatchPatchRequestSchema, CompactAckSchema, CompactBodySchema, CreateThreadBodyVariantsSchema, DeviceSchema,
  CreateWorkRequestSchema, DeleteWorkResponseSchema, GraduationConfirmBodySchema, GraduationPreviewSchema, GraduationStatusSchema,
  ListPromptsResponseSchema, MachineKeyAckBodySchema, MintPairingCodeRequestSchema, MintPairingCodeResponseSchema, PageOf, PairRequestSchema,
  PairResponseSchema, PatchWorkOpSchema, PromptViewSchema, PutPromptBodySchema, PutWolfSettingsBodySchema, RemoveThreadResponseSchema,
  RestartResponseSchema, RetireWolfResponseSchema, RevokeDeviceResponseSchema, SkipCardRequestSchema, SubmitAckSchema, SubmitRequestSchema,
  ThreadSettingsPatchSchema, ThreadSummarySchema, WolfSettingsViewSchema, WorkItemResponseSchema, WorkListItemSchema, WorkRecordResponseSchema,
  AbortResponseSchema, PageQuerySchema, ApprovalListResponseSchema, ApprovalResponseSchema, AttachmentSchema, ThreadEventSchema, WorkWriteItemSchema,
} from "@wolfpack/protocol";
import type { AppendRecordBody, Focus, Health, MachineCommandBody, MachineCreateBody, MachineKeys, MachineUpdateBody, NameRef, RejectRequestBody, Rev, SetFocusBody, UploadBody, WolfCreateBody, WorkspaceShapeBody, WorkspaceUpdateBody } from "./wire.js";

export interface Op<A, R> { readonly method: string; readonly path: string; readonly kind: "json" | "sse"; readonly _a?: A; readonly _r?: R }
const op = <A, R>(method: string, path: string): Op<A, R> => ({ method, path, kind: "json" });
const sse = <A, R>(method: string, path: string): Op<A, R> => ({ method, path, kind: "sse" });

/** Output type of a zod schema (zod is not a direct dependency of the SDK, so no `z.infer`). */
type I<S extends { _output: unknown }> = S["_output"];
type Page<T> = PageOf<T>;
type PQ = I<typeof PageQuerySchema>;
type Id = { id: string };
type Ok = I<typeof AbortResponseSchema>;

export const ops = {
  health: {
    get: op<void, Health>("GET", "/healthz"),
  },
  identity: {
    pair: op<{ body: I<typeof PairRequestSchema> }, I<typeof PairResponseSchema>>("POST", "/v1/pair"),
    listTokens: op<{ query?: PQ }, Page<I<typeof DeviceSchema>>>("GET", "/v1/tokens"),
    revokeToken: op<{ path: Id }, I<typeof RevokeDeviceResponseSchema>>("DELETE", "/v1/tokens/:id"),
    mintPairingCode: op<{ body: I<typeof MintPairingCodeRequestSchema> }, I<typeof MintPairingCodeResponseSchema>>("POST", "/v1/tokens/pairing-codes"),
  },
  machines: {
    list: op<{ query?: PQ } | void, Page<NameRef>>("GET", "/v1/machines"),
    create: op<{ body: MachineCreateBody }, NameRef>("POST", "/v1/machines"),
    get: op<{ path: Id }, NameRef>("GET", "/v1/machines/:id"),
    update: op<{ path: Id; body: MachineUpdateBody }, NameRef>("PATCH", "/v1/machines/:id"),
    delete: op<{ path: Id }, Ok>("DELETE", "/v1/machines/:id"),
    command: op<{ path: Id; body: MachineCommandBody }, { commandId: string }>("POST", "/v1/machines/:id/commands"),
    keys: op<{ path: Id }, MachineKeys>("GET", "/v1/machines/:id/keys"),
    ackKey: op<{ path: Id; body: I<typeof MachineKeyAckBodySchema> }, Ok>("POST", "/v1/machines/:id/key/ack"),
  },
  wolves: {
    list: op<{ query?: PQ } | void, Page<NameRef>>("GET", "/v1/wolves"),
    create: op<{ body: WolfCreateBody }, NameRef>("POST", "/v1/wolves"),
    get: op<{ path: { name: string } }, I<typeof WolfSettingsViewSchema>>("GET", "/v1/wolves/:name"),
    update: op<{ path: { name: string }; body: I<typeof PutWolfSettingsBodySchema> }, I<typeof WolfSettingsViewSchema>>("PATCH", "/v1/wolves/:name"),
    retire: op<{ path: { name: string } }, I<typeof RetireWolfResponseSchema>>("POST", "/v1/wolves/:name/retire"),
    restart: op<{ path: { name: string } }, I<typeof RestartResponseSchema>>("POST", "/v1/wolves/:name/restart"),
    listPrompts: op<{ path: { name: string } }, I<typeof ListPromptsResponseSchema>>("GET", "/v1/wolves/:name/prompts"),
    putPrompts: op<{ path: { name: string }; body: I<typeof PutPromptBodySchema> }, I<typeof PromptViewSchema>>("PUT", "/v1/wolves/:name/prompts"),
  },
  workspaces: {
    list: op<{ query?: PQ } | void, Page<NameRef>>("GET", "/v1/workspaces"),
    get: op<{ path: Id }, NameRef>("GET", "/v1/workspaces/:id"),
    update: op<{ path: Id; body: WorkspaceUpdateBody }, NameRef>("PATCH", "/v1/workspaces/:id"),
    putShape: op<{ path: Id; body: WorkspaceShapeBody }, Rev>("PUT", "/v1/workspaces/:id/shape"),
  },
  work: {
    list: op<{ query?: PQ & { workspace?: string; stage?: string; assignee?: string; partOf?: string } } | void, Page<I<typeof WorkListItemSchema>>>("GET", "/v1/work"),
    create: op<{ body: I<typeof CreateWorkRequestSchema> | I<typeof CreateWorkRequestSchema>[] }, I<typeof WorkItemResponseSchema>>("POST", "/v1/work"),
    patchBatch: op<{ body: I<typeof BatchPatchRequestSchema> }, { items: I<typeof WorkWriteItemSchema>[] }>("PATCH", "/v1/work"),
    get: op<{ path: Id }, I<typeof WorkItemResponseSchema>>("GET", "/v1/work/:id"),
    update: op<{ path: Id; body: I<typeof PatchWorkOpSchema> }, I<typeof WorkItemResponseSchema>>("PATCH", "/v1/work/:id"),
    delete: op<{ path: Id }, I<typeof DeleteWorkResponseSchema>>("DELETE", "/v1/work/:id"),
    getRecord: op<{ path: Id; query?: PQ }, I<typeof WorkRecordResponseSchema>>("GET", "/v1/work/:id/record"),
    appendRecord: op<{ path: Id; body: AppendRecordBody }, Ok>("POST", "/v1/work/:id/record"),
    hold: op<{ path: Id }, I<typeof WorkItemResponseSchema>>("PUT", "/v1/work/:id/hold"),
    unhold: op<{ path: Id }, I<typeof WorkItemResponseSchema>>("DELETE", "/v1/work/:id/hold"),
    graduate: op<{ path: Id }, I<typeof GraduationPreviewSchema>>("POST", "/v1/work/:id/graduation"),
    graduationStatus: op<{ path: Id }, I<typeof GraduationStatusSchema>>("GET", "/v1/work/:id/graduation"),
    confirmGraduation: op<{ path: Id; body: I<typeof GraduationConfirmBodySchema> }, I<typeof GraduationStatusSchema>>("POST", "/v1/work/:id/graduation/confirm"),
    listRequests: op<{ query?: PQ } | void, I<typeof ApprovalListResponseSchema>>("GET", "/v1/work/requests"),
    approveRequest: op<{ path: { rid: string } }, I<typeof ApprovalResponseSchema>>("POST", "/v1/work/requests/:rid/approve"),
    rejectRequest: op<{ path: { rid: string }; body: RejectRequestBody }, I<typeof ApprovalResponseSchema>>("POST", "/v1/work/requests/:rid/reject"),
  },
  threads: {
    list: op<{ query?: PQ & { wolf?: string } } | void, Page<I<typeof ThreadSummarySchema>>>("GET", "/v1/threads"),
    create: op<{ body: I<typeof CreateThreadBodyVariantsSchema> & { wolf: string } }, I<typeof ThreadSummarySchema>>("POST", "/v1/threads"),
    get: op<{ path: Id }, I<typeof ThreadSummarySchema>>("GET", "/v1/threads/:id"),
    update: op<{ path: Id; body: I<typeof ThreadSettingsPatchSchema> & { closed?: boolean } }, I<typeof ThreadSummarySchema>>("PATCH", "/v1/threads/:id"),
    delete: op<{ path: Id }, I<typeof RemoveThreadResponseSchema>>("DELETE", "/v1/threads/:id"),
    getFocus: op<{ path: Id }, Focus>("GET", "/v1/threads/:id/focus"),
    setFocus: op<{ path: Id; body: SetFocusBody }, Focus>("PUT", "/v1/threads/:id/focus"),
    clearFocus: op<{ path: Id }, Focus>("DELETE", "/v1/threads/:id/focus"),
    compact: op<{ path: Id; body: I<typeof CompactBodySchema> }, I<typeof CompactAckSchema>>("POST", "/v1/threads/:id/compact"),
    abort: op<{ path: Id; body?: Record<string, never> }, Ok>("POST", "/v1/threads/:id/abort"),
    submit: op<{ path: Id; body: I<typeof SubmitRequestSchema> }, I<typeof SubmitAckSchema>>("POST", "/v1/threads/:id/submit"),
    answerCard: op<{ path: { id: string; callId: string }; body: Omit<I<typeof AnswerCardRequestSchema>, "threadId" | "callId"> }, Ok>("POST", "/v1/threads/:id/cards/:callId/answer"),
    skipCard: op<{ path: { id: string; callId: string }; body?: Omit<I<typeof SkipCardRequestSchema>, "threadId" | "callId"> }, Ok>("POST", "/v1/threads/:id/cards/:callId/skip"),
    stream: sse<{ path: Id }, I<typeof ThreadEventSchema>>("GET", "/v1/threads/:id/stream"),
    children: op<{ path: Id; query?: PQ }, Page<I<typeof ThreadSummarySchema>>>("GET", "/v1/threads/:id/children"),
  },
  attachments: {
    upload: op<{ body: UploadBody }, I<typeof AttachmentSchema>>("POST", "/v1/attachments"),
    get: op<{ path: Id }, I<typeof AttachmentSchema>>("GET", "/v1/attachments/:id"),
  },
} as const;
