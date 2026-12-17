/**
 * The strict /v1 route table (design 06 §3 resource map). Additive: the hub, SDK and CLI keep `ROUTES` in ../routes.ts
 * until F18 moves them here. One entry per method+path.
 *
 * Rules:
 * - `/v1` everywhere except `/healthz`; pairing is `/v1/pair`. Auth-exempt is derived from `isAuthExempt` (headers.ts).
 * - No route accepts unknown fields: every top-level request and response object is strict. Existing protocol schemas
 *   are re-used and made strict at the top level only; nested objects of those schemas keep their own strictness
 *   (F18 tightens them while moving each route).
 * - List routes return `pageSchema(item)` and take `PageQuerySchema`.
 * - `shape: "existing"` = built from a schema that exists in protocol today; `"minimal"` = no schema existed, a minimal
 *   strict one is defined here (owner of the real shape named in `note`).
 * - Path params are derived from the path (`:id` -> string).
 */
import { ThreadChangesResponseSchema, ThreadChangeSetResponseSchema, WorkspaceBaseDiffResponseSchema, WorkspaceDiffResponseSchema, WorkspaceEventSchema, WorkspaceFileResponseSchema, WorkspaceListingResponseSchema, WorkspaceTreeResponseSchema, WorkspaceCleanupPlanBodySchema, WorkspaceCleanupPlanResponseSchema, WorkspaceCleanupApplyBodySchema, WorkspaceCleanupApplyResponseSchema, WorkspaceRebuildPlanBodySchema, WorkspaceRebuildPlanResponseSchema, WorkspaceRebuildBodySchema, WorkspaceRebuildStartResponseSchema, WorkspaceRebuildJobSchema, WorkspaceRebuildAbortResponseSchema } from "../workspace-api.js";
import { z } from "zod";
import { ROUTES as LEGACY_ROUTES, type RouteDef } from "../routes.js";
import { ContributionBodySchema } from "../contribution.js";
import { KbCommitListQuerySchema, KbCommitListResponseSchema } from "../kb-commits.js";
import { KbSearchBodySchema, KbSearchResponseSchema } from "../kb-search.js";
import { V1_ERROR_STATUS, type V1ErrorCode } from "./errors.js";
import { isAuthExempt } from "./headers.js";
import { PageQuerySchema, pageSchema } from "./pagination.js";
import { EventsQuerySchema } from "./events.js";
import { WORK_ROUTE_PERMISSIONS, type WorkPermission } from "./permissions.js";
import {
  AbortRequestSchema, AnswerCardRequestSchema, BindCardTextBodySchema, CardNoteBodySchema, PendingCardSchema, SaveCardPageBodySchema, SubmitCardBodySchema, CloseThreadResponseSchema, CompactAckSchema, CompactBodySchema,
  MemoryTreeSchema, MemoryNodeObservationsSchema, ConsolidateResponseSchema, ConsolidateStartedResponseSchema, CreateThreadBodyVariantsSchema, KeepLocalBodySchema, KeepLocalResponseSchema, MemoryTopicSchema, GraduationConfirmBodySchema, GraduationObservationsSchema, GraduationPreviewBodySchema, GraduationStartSchema, GraduationStatusSchema,
  KbActivityResponseSchema, KbEntryDetailSchema, KbGraphSchema, MemoryObservationsSchema, MemoryStatusSchema, MemoryTopicsSchema,
  PromoteBodySchema, PromoteResponseSchema, RemoveThreadResponseSchema, SkipCardRequestSchema, SubmitAckSchema, SubmitRequestSchema,
  ThreadSettingsPatchSchema, ThreadSummarySchema, ThreadDetailSchema, ThreadContextSchema, ThreadGitSchema, ThreadCostSchema, LedgerResponseSchema, SubagentSummarySchema, AnyThreadSummarySchema, WorkListItemSchema, WorkRecordResponseSchema,
} from "../schemas.js";
import { ApprovalListResponseSchema, ApprovalResponseSchema, CreateApprovalRequestBodySchema, DirectGraduateBodySchema, DirectGraduateResponseSchema } from "../work-approvals.js";
import { FlushWorkObservationsResponseSchema, PostWorkObservationsBodySchema, PostWorkObservationsResponseSchema, WorkObservationsResponseSchema } from "../work-observations.js";
import { DeviceSchema, MintPairingCodeRequestSchema, MintPairingCodeResponseSchema, PairRequestSchema, PairResponseSchema, RevokeDeviceResponseSchema } from "../pairing.js";
import { WorkspaceBranchesSchema, WorkspaceDocDeleteQuerySchema, WorkspaceDocPutBodySchema, WorkspaceDocPutResponseSchema, WorkspaceDocRevisionsSchema, WorkspaceDocSchema, WorkspaceInstructionsManifestSchema, WorkspaceCreateBodySchema, WorkspaceDeleteResponseSchema, WorkspaceShapePutBodySchema, WorkspaceShapePutResponseSchema, WorkspaceSummarySchema, WorkspaceUpdateBodySchema, WorkspaceViewSchema } from "./workspace.js";
import { HubSettingsSchema } from "../hub-settings.js";
import { KbDeleteRequestSchema, KbHistoryResponseSchema, KbManageResponseSchema, KbMoveRequestSchema, KbRestoreRequestSchema, KbRetireRequestSchema } from "../kb-manage.js";
import { KbCurationPlanSchema, KbSettingsPatchSchema, KbSettingsViewSchema } from "../kb-settings.js";
import { PrefBodySchema, PrefResponseSchema } from "../prefs.js";
import { GraphPositionsAckSchema, GraphPositionsBodySchema, GraphPositionsResponseSchema } from "../graph-positions.js";
import { ActivityHistoryPageSchema, ActivityHistoryQuerySchema } from "../activity-record.js";
import { PresenceSnapshotSchema } from "../activity.js";
import { ModelCatalogSchema } from "../models.js";
import { NeedsYouQuerySchema, NeedsYouSchema } from "../needs-you.js";
import { CommandRequestSchema, CommandResponseSchema } from "../command.js";
import { ConsolePresenceBodySchema, PackHealthSchema, PresenceResponseSchema } from "../presence.js";
import { PackGraphSchema } from "../graph.js";
import { UpdateNotesQuerySchema, UpdateNotesSchema, UpdatesViewSchema } from "../hub-updates.js";
import { ListPromptsResponseSchema, PromptViewSchema, PutPromptBodySchema } from "../prompts.js";
import { RegistryInstancesResponseSchema } from "../registry.js";
import { RestartResponseSchema } from "../wolf-settings.js";
import { MachineKeyAckBodySchema } from "../inventory.js";
import {
  CreateWorkRequestSchema, DeleteWorkResponseSchema, PostWorkResponseSchema, RecordAppendBodySchema, RecordAppendResponseSchema, SinglePatchWorkOpSchema, WorkItemResponseSchema,
} from "../work-writes.js";
import { BatchPatchRequestSchema, BatchPatchResponseSchema } from "./batch.js";
import { MemoryPlanSchema, MemorySettingsPatchSchema, MemorySettingsUpdateSchema, MemorySettingsViewSchema } from "./memory.js";
import { UsagePageSchema, UsageQuerySchema, UsageStatsQuerySchema, UsageStatsSchema, UsageSummaryAckSchema, UsageSummaryBodySchema } from "./usage.js";

export type V1HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface V1Route {
  method: V1HttpMethod;
  path: string;
  authExempt: boolean;
  /** Permission ref for work routes, from WORK_ROUTE_PERMISSIONS (permissions.ts). */
  permission?: WorkPermission;
  params: z.ZodType;
  query?: z.ZodType;
  body?: z.ZodType;
  /** JSON response; null for a stream route (`stream`). */
  response: z.ZodType | null;
  stream?: "sse";
  /** Every code this route can return. Built from the shape: auth, version gate, body, :id and the extras given. */
  errors: readonly V1ErrorCode[];
  shape: "existing" | "minimal";
  note?: string;
}

/** Top-level strict: an object schema rejects unknown keys; other schema kinds pass through unchanged. */
function strict<T extends z.ZodType>(s: T): T {
  if (s instanceof z.ZodObject) return s.strict() as unknown as T;
  const def = (s as unknown as { _zod: { def: { type: string; discriminator?: string; options?: z.ZodType[] } } })._zod.def;
  if (def.type === "union" && def.discriminator && def.options) {
    return z.discriminatedUnion(def.discriminator, def.options.map(strict) as unknown as [z.ZodObject, ...z.ZodObject[]]) as unknown as T;
  }
  return s;
}

/** CreateThreadRequestSchema is an intersection (wolf + variants), which cannot be made strict side by side: fold wolf into each variant. */
const CreateThreadBody = z.discriminatedUnion(
  "kind",
  CreateThreadBodyVariantsSchema.options.map((o) => o.extend({ wolf: z.string() }).strict()) as unknown as [z.ZodObject, ...z.ZodObject[]],
);

const Id = z.string().min(1);
/** Minimal strict object, for shapes no protocol schema defines yet. */
const obj = <S extends z.ZodRawShape>(shape: S) => z.strictObject(shape);
const Ok = obj({ ok: z.literal(true) });
const Accepted = obj({ accepted: z.literal(true) });
/** A bag whose content another feature owns (pack file, shape, settings value). Strict at the top, open inside by necessity. */
const Bag = z.record(z.string(), z.unknown());
const Rev = obj({ revision: Id });
const PackNum = z.number().int().nonnegative();
const PackRev = obj({ revision: PackNum, etag: Id, pack: Bag });
const PackWolfRes = obj({ revision: PackNum, etag: Id, wolf: Bag });
const ListQ = PageQuerySchema;
const Items = <T extends z.ZodTypeAny>(item: T) => pageSchema(item);
const NameRef = obj({ id: Id, name: z.string().optional() });
/** A wolf list row (F5-10): the pack entry plus live state, with the legacy roster fields (id, host, status, color, librarian, kbReadable) kept until F17. */
const WolfRow = obj({
  id: Id, name: Id, machine: Id.optional(), host: z.string().optional(), state: z.string(), status: z.string(),
  budget: Bag.optional(), plugins: z.array(z.string()).optional(), roles: Bag.optional(), tools: z.array(z.string()).optional(),
  persona: Bag.optional(), models: Bag.optional(), tiers: Bag.optional(), runtime: Bag.optional(),
  color: z.string().optional(), librarian: z.boolean().optional(), kbReadable: z.boolean().optional(),
});

function paramsOf(path: string): z.ZodType {
  const names = [...path.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1]!);
  return z.strictObject(Object.fromEntries(names.map((n) => [n, Id])));
}

interface Def {
  query?: z.ZodType;
  body?: z.ZodType;
  response?: z.ZodType | null;
  stream?: "sse";
  extra?: V1ErrorCode[];
  minimal?: boolean;
  note?: string;
}

function r(method: V1HttpMethod, path: string, d: Def = {}): V1Route {
  const authExempt = isAuthExempt(path);
  const errors = new Set<V1ErrorCode>(["version_mismatch", "rate_limited"]);
  if (!authExempt) errors.add("unauthenticated").add("forbidden");
  if (d.body || d.query) errors.add("invalid_request");
  if (path.includes(":")) errors.add("not_found");
  if (method !== "GET" && path.startsWith("/v1/work")) errors.add("precondition_failed");
  for (const e of d.extra ?? []) errors.add(e);
  const key = `${method} ${path}`;
  const perm = (WORK_ROUTE_PERMISSIONS as Record<string, { permission: WorkPermission }>)[key]?.permission;
  return {
    method,
    path,
    authExempt,
    ...(perm ? { permission: perm } : {}),
    params: paramsOf(path),
    ...(d.query ? { query: strict(d.query) } : {}),
    ...(d.body ? { body: strict(d.body) } : {}),
    response: d.response === null ? null : strict(d.response ?? Ok),
    ...(d.stream ? { stream: d.stream } : {}),
    errors: [...errors],
    shape: d.minimal || d.response === undefined ? "minimal" : "existing",
    ...(d.note ? { note: d.note } : {}),
  };
}

const idem = ["idempotency_mismatch"] as const;
const WRITE_EXTRA = [...idem, "conflict"] as V1ErrorCode[];
const machineErrs = ["machine_offline", "machine_timeout"] as V1ErrorCode[];


/**
 * Routes hubd answers (its own handlers, or relayed to the wolf host) that had no entry here: ported from the legacy
 * `ROUTES` table (../routes.ts) with their body and response schemas, so the hub's dispatch table and this one name the same
 * method+path set (F18-5 part A). The legacy table keeps answering until the delete step (F18-6); registry/* goes with it.
 */
const PORTED_FROM_LEGACY = ["hubMaintenanceKbRetire", "hubMaintenanceRebuild", "getWorkspaceStatus", "uploadAttachment", "getAttachment", "getDiagram", "getPrompt", "getWolfSettings", "putWolfSettings", "revealWolfSetting", "getThreadSettings", "archiveThread", "getSessionSizes", "listCards", "streamWolfEvents", "streamWolfActivity", "flushWorkObservations", "graduationBusy", "graduationPromote", "getMemoryStatus", "getFrameFile", "getMemorySessionTopics", "listWork", "getWorkRecord", "hubContributionReceipts", "hubContributionCheck", "hubGraduateWork", "hubGetApproval", "hubKbCommit", "hubKbRemoveSection", "hubKbRebuildPreview", "hubKbRebuildApply", "hubKbRebuildRestore", "hubKbRebuildList", "hubKbChanges", "hubMachineKeys", "hubKbDomain", "hubKbManifest", "hubKbManifestDiff", "hubIssueToken", "hubGateToken", "hubInstall", "hubPairPage", "hubActivityIngest", "hubActivityStats", "previewGraduation", "confirmGraduation", "graduationStatus", "graduationObservations", "getKbGraph", "getKbEntry", "registryListHosts", "registryGetHost", "registryCreateHost", "registryUpdateHost", "registryDeleteHost", "registryListWolves", "registryGetWolf", "registryCreateWolf", "registryUpdateWolf", "registryDeleteWolf", "registryRetireWolf", "registryListDomains", "registryGetDomain", "registryCreateDomain", "registryUpdateDomain", "registryDeleteDomain", "registryListSubscriptions", "registryGetSubscription", "registryCreateSubscription", "registryDeleteSubscription"] as const;

function portLegacy(name: string): V1Route {
  const d = (LEGACY_ROUTES as Record<string, RouteDef>)[name]!;
  const sse = d.response.kind === "sse";
  const json = d.response.kind === "json";
  const route = r(d.method, d.path, {
    ...(d.body ? { body: d.body } : {}),
    response: json ? (d.response as { schema: z.ZodType }).schema : null,
    ...(sse ? { stream: "sse" as const } : {}),
    minimal: true,
    extra: [...(d.scope === "hub" ? [] : machineErrs), "invalid_request", "conflict", "precondition_failed", "precondition_required", "not_configured", "too_large", "thread_closed", "busy", "machine_offline", "machine_timeout", "kb_unavailable", "memory_unavailable", "promote_unavailable", "knowledge_disabled", "thread_open", "thread_graduated", "preview_stale", "engine_error", "request_timeout", ...idem] as V1ErrorCode[],
    note: `Ported from the legacy route table (${name}); schemas are the legacy ones until F18 tightens them.`,
  });
  const exempt = d.public === true || route.authExempt;
  return { ...route, authExempt: exempt };
}

export const V1_ROUTES: readonly V1Route[] = [
  r("GET", "/healthz", { response: obj({ ok: z.literal(true), version: z.string().optional(), service: z.string().optional(), host: z.string().optional(), machine: z.string().optional(), uptimeS: z.number().optional(), lag: Bag.optional(), hosts: z.array(Bag).optional() }), minimal: true, note: "Public liveness body as hubd and workerd serve it today (health.ts)." }),

  // Pack (F5)
  r("GET", "/v1/pack", { response: PackRev, minimal: true, note: "F5-4: the pack plus ETag <epoch>.<revision>; revision is the pack.yaml counter, a number." }),
  r("PUT", "/v1/pack", { body: obj({ pack: Bag }), response: PackRev, minimal: true, extra: ["precondition_failed", "precondition_required", ...idem] }),
  r("PATCH", "/v1/pack", { body: obj({ patch: Bag }), response: PackRev, minimal: true, extra: ["precondition_failed", "precondition_required", ...idem] }),

  // Machines
  r("GET", "/v1/machines", { response: obj({ revision: PackNum, etag: Id, machines: z.array(Bag) }), minimal: true, note: "F5-4: the declared machines plus link (online/offline/unknown)." }),
  r("GET", "/v1/machines/:id", { response: obj({ revision: PackNum, etag: Id, machine: Bag }), minimal: true, note: "F5-4: the pack machine plus link." }),
  r("PATCH", "/v1/machines/:id", { body: Bag, response: obj({ revision: PackNum, etag: Id, machine: Bag }), minimal: true, extra: ["precondition_failed", "precondition_required"] }),
  r("POST", "/v1/machines/:id/commands", { body: strict(CommandRequestSchema), response: CommandResponseSchema, note: "The hub answers 409 (not_sent_*) and 504 (timeout) with this same body: a result, not an error. Owner devices only.", minimal: true, extra: [...machineErrs, ...idem] }),
  r("GET", "/v1/machines/:id/keys", { response: obj({ keys: z.array(obj({ name: Id, set: z.boolean() })), machineKey: obj({ publicKey: Id, fingerprint: Id, changed: z.boolean() }).optional() }), minimal: true, note: "`machineKey` is the machine's public key to seal a key to, its fingerprint, and `changed` (true until an owner acks a new key)." }),
  r("POST", "/v1/machines/:id/key/ack", { body: MachineKeyAckBodySchema, response: Ok }),

  // Wolves
  r("GET", "/v1/wolves", { query: ListQ, response: Items(WolfRow).extend({ wolves: z.array(Bag).optional() }), minimal: true, note: "F5-10: pack-backed rows; `wolves` is the legacy roster array, kept until F17." }),
  r("POST", "/v1/wolves", { body: Bag, response: PackWolfRes, minimal: true, extra: WRITE_EXTRA }),
  r("GET", "/v1/wolves/:name", { response: PackWolfRes, minimal: true, note: "F5-4: the pack entry of the wolf plus state; the wolf-host settings view is GET /v1/wolves/:name/settings." }),
  r("PATCH", "/v1/wolves/:name", { body: Bag, response: PackWolfRes, minimal: true, extra: ["precondition_failed", "precondition_required"] }),
  r("DELETE", "/v1/wolves/:name", { response: obj({ revision: PackNum, etag: Id, deleted: Id }), minimal: true, extra: ["conflict", "precondition_failed", "precondition_required"] }),
  r("POST", "/v1/wolves/:name/retire", { body: obj({ reassignTo: Id.optional() }), response: obj({ revision: PackNum, etag: Id, wolf: Bag, reassigned: z.array(Id), released: z.array(Id) }), minimal: true, extra: ["precondition_failed", "precondition_required"] }),
  r("POST", "/v1/wolves/:name/settings/restart", { response: RestartResponseSchema, extra: machineErrs }),
  r("GET", "/v1/wolves/:name/prompts", { response: ListPromptsResponseSchema, extra: machineErrs }),
  r("PUT", "/v1/wolves/:name/prompts/:id", { body: PutPromptBodySchema, response: PromptViewSchema, extra: [...machineErrs, "precondition_failed"], note: "A text whose `{{placeholders}}` do not match the prompt's contract is 400 `invalid_request` with `details: {kind: \"placeholder\", missing, unknown}`." }),
  r("DELETE", "/v1/wolves/:name/prompts/:id", { response: PromptViewSchema, extra: [...machineErrs, "precondition_failed"], note: "Resets the prompt to its built-in text and answers the view. Header `If-Match` is the prompt's etag, as PUT." }),

  // Workspaces
  r("GET", "/v1/workspaces", { query: ListQ, response: Items(WorkspaceSummarySchema), note: "F6-4: the registry workspaces with their shape revision." }),
  r("POST", "/v1/workspaces", { body: WorkspaceCreateBodySchema, response: WorkspaceViewSchema, extra: WRITE_EXTRA, note: "F6-13: creates the registry entry, its KB folder and the default shape (owner). Replaces POST /v1/registry/domains." }),
  r("GET", "/v1/workspaces/:id", { response: WorkspaceViewSchema }),
  r("PATCH", "/v1/workspaces/:id", { body: WorkspaceUpdateBodySchema, response: WorkspaceViewSchema, extra: ["precondition_failed"], note: "Owner. label, description, color, and the hub-owned gates and roles." }),
  r("DELETE", "/v1/workspaces/:id", { response: WorkspaceDeleteResponseSchema, extra: ["conflict"], note: "F6-13: owner; 409 while a wolf still subscribes. The KB folder stays. Replaces DELETE /v1/registry/domains/:name." }),
  r("PUT", "/v1/workspaces/:id/shape", { body: WorkspaceShapePutBodySchema, response: WorkspaceShapePutResponseSchema, extra: ["precondition_failed", "conflict"], note: "Owner. A push from workspace.yaml: 409 conflict when basedOnRevision is stale, 400 when the shape is invalid." }),
  // Workspace API (wolfd): live change sets, branch tree, file text and the event stream. Read-only.
  r("GET", "/v1/wolves/:name/workspace/tree", { query: obj({ root: z.string().min(1), fresh: z.literal("1").optional() }), response: WorkspaceTreeResponseSchema, extra: machineErrs, note: "The BranchNode tree of a registered root (403 `forbidden` otherwise). `fresh=1` is honoured at most once per 2 s per root, else the cached tree answers." }),
  r("GET", "/v1/threads/:id/changes", { response: ThreadChangesResponseSchema, extra: machineErrs, note: "Every change set of the thread." }),
  r("GET", "/v1/threads/:id/changes/:setId", { response: ThreadChangeSetResponseSchema, extra: machineErrs, note: "One change set; 404 when it is unknown or belongs to another thread." }),
  r("GET", "/v1/wolves/:name/workspace/diff", { query: obj({ set: z.string().min(1), path: z.string().min(1) }), response: WorkspaceDiffResponseSchema, extra: machineErrs, note: "Unified diff of one file of a set (404 unless the set's thread belongs to this wolf). 403 `forbidden` with details.reason `denied` for secret-like paths. Console and browser tokens only." }),
  r("GET", "/v1/wolves/:name/workspace/base-diff", { query: obj({ set: z.string().min(1) }), response: WorkspaceBaseDiffResponseSchema, extra: machineErrs, note: "The set's files against its base ref (advisory, cached about 2 s). Same binding as the diff route." }),
  r("GET", "/v1/wolves/:name/workspace/listing", { query: obj({ root: z.string().min(1), dir: z.string().optional() }), response: WorkspaceListingResponseSchema, extra: machineErrs, note: "Immediate children of `dir` (default the root) with recursive line totals for directories; tracked plus untracked-not-ignored files, denylisted paths left out. Cached per root up to 30 s. `truncated` when the build hit its 50k-file or 10 s bound. 400 bad dir, 403 unregistered root. Console and browser tokens only." }),
  r("GET", "/v1/wolves/:name/workspace/file", { query: obj({ root: z.string().min(1), path: z.string().min(1), max: z.string().regex(/^\d+$/).optional() }), response: WorkspaceFileResponseSchema, extra: machineErrs, note: "Text of one regular file under a registered root (cap 1 MiB, max 2 MiB). 400 bad path, 403 outside the root or denied (details.reason `denied`). Console and browser tokens only." }),
  r("GET", "/v1/wolves/:name/workspace/events", { response: null, stream: "sse", extra: machineErrs, note: "SSE of WorkspaceEvent: `id: <boot>:<seq>`; Last-Event-ID resumes, else hello/resync. 429 `rate_limited` past 8 subscribers." }),
  r("POST", "/v1/wolves/:name/workspace/cleanup/plan", { body: WorkspaceCleanupPlanBodySchema, response: WorkspaceCleanupPlanResponseSchema, extra: ["forbidden", ...machineErrs], note: "Owner devices only. Lists finished worktrees under a registered root and returns a single-use token (60 s)." }),
  r("POST", "/v1/wolves/:name/workspace/cleanup/apply", { body: WorkspaceCleanupApplyBodySchema, response: WorkspaceCleanupApplyResponseSchema, extra: ["forbidden", "conflict", ...machineErrs], note: "Owner devices only. Removes the selected planned worktrees; the token is spent by the call." }),
  r("POST", "/v1/wolves/:name/workspace/rebuild/plan", { body: WorkspaceRebuildPlanBodySchema, response: WorkspaceRebuildPlanResponseSchema, extra: machineErrs, note: "Owner devices only. The confirm-screen data: manifest (setup commands, env names), digest, manifestRef, targetDir. Runs nothing." }),
  r("POST", "/v1/wolves/:name/workspace/rebuild", { body: WorkspaceRebuildBodySchema, response: WorkspaceRebuildStartResponseSchema, extra: ["conflict", ...machineErrs], note: "Owner devices only. Answers 202 `{jobId}`. 409 `digest_mismatch` when the manifest changed since the plan; 409 when a rebuild of the same target runs. `force` only reuses a dirty clone." }),
  r("GET", "/v1/wolves/:name/workspace/rebuild/:jobId", { response: WorkspaceRebuildJobSchema, extra: machineErrs, note: "Job state and the RebuildResult. Progress arrives as `workspace.rebuild` events." }),
  r("DELETE", "/v1/wolves/:name/workspace/rebuild/:jobId", { response: WorkspaceRebuildAbortResponseSchema, extra: machineErrs, note: "Aborts a running job." }),
  r("GET", "/v1/workspaces/:id/branches", { response: WorkspaceBranchesSchema, extra: machineErrs, note: "The branch tree of a git workspace (home, feature branches, task worktrees), relayed to the wolf hosting it. 404 for a folder workspace." }),
  r("GET", "/v1/workspaces/:id/instructions", { response: WorkspaceInstructionsManifestSchema, note: "0119: the hub-held instructions and standards (no tombstones). ?text=1 includes the text." }),
  r("GET", "/v1/workspaces/:id/instructions/:name", { response: WorkspaceDocSchema, note: "0119: one document; 404 when never written." }),
  r("PUT", "/v1/workspaces/:id/instructions/:name", { body: WorkspaceDocPutBodySchema, response: WorkspaceDocPutResponseSchema, extra: ["conflict"], note: "Owner. 409 conflict (with the current revision) when basedOnRevision is stale; 400 over 64 KB." }),
  r("DELETE", "/v1/workspaces/:id/instructions/:name", { query: WorkspaceDocDeleteQuerySchema, response: WorkspaceDocPutResponseSchema, extra: ["conflict"], note: "Owner. ?basedOnRevision=N (required); writes a tombstone revision, 409 conflict when stale, 404 when absent." }),
  r("GET", "/v1/workspaces/:id/instructions/:name/revisions", { response: WorkspaceDocRevisionsSchema, note: "0119: up to 20 revisions, newest first." }),

  // Work (permissions come from WORK_ROUTE_PERMISSIONS)
  r("GET", "/v1/work", { query: PageQuerySchema.extend({ workspace: Id.optional(), stage: z.string().optional(), assignee: z.string().optional(), partOf: z.string().optional(), fields: z.literal("summary").optional(), archived: z.enum(["0", "1"]).optional(), ids: z.string().optional() }), response: Items(WorkListItemSchema), extra: ["not_found"], note: "F7-11: `ids` is comma-separated full ids (at most 200, answered in that order); `archived=1` keeps archived and graduated items; `fields=summary` is the list shape. `workspace` may be left out when `ids` or `partOf` is given." }),
  r("POST", "/v1/work", { body: z.union([CreateWorkRequestSchema.strict(), z.array(CreateWorkRequestSchema.strict()).min(1)]), response: PostWorkResponseSchema, extra: WRITE_EXTRA }),
  r("PATCH", "/v1/work", { body: BatchPatchRequestSchema, response: BatchPatchResponseSchema, extra: ["precondition_failed", "gate_required", ...idem] }),
  r("GET", "/v1/work/:id", { response: WorkItemResponseSchema }),
  r("PATCH", "/v1/work/:id", { body: SinglePatchWorkOpSchema, response: WorkItemResponseSchema, extra: ["gate_required", "not_ready", "conflict"], note: "One op per item; If-Match is a header. Cross-item batches use PATCH /v1/work." }),
  r("DELETE", "/v1/work/:id", { response: DeleteWorkResponseSchema, extra: ["gate_required"] }),
  r("GET", "/v1/work/:id/record", { query: ListQ, response: WorkRecordResponseSchema }),
  r("POST", "/v1/work/:id/record", { body: RecordAppendBodySchema, response: RecordAppendResponseSchema, extra: ["conflict", ...idem] }),
  r("PUT", "/v1/work/:id/hold", { response: WorkItemResponseSchema, extra: ["assignee_busy", "not_ready", "gate_required"] }),
  r("DELETE", "/v1/work/:id/hold", { response: WorkItemResponseSchema }),
  r("GET", "/v1/work/:id/observations", { response: WorkObservationsResponseSchema }),
  r("POST", "/v1/work/:id/observations", { query: z.object({ wolf: z.string().optional() }), body: PostWorkObservationsBodySchema, response: PostWorkObservationsResponseSchema }),
  r("POST", "/v1/work/:id/observations/flush", { response: FlushWorkObservationsResponseSchema }),
  r("POST", "/v1/work/:id/graduation", { response: GraduationStatusSchema, extra: ["gate_required", "not_ready", "preview_stale", ...machineErrs], note: "Owner: confirms the stored preview now (no token)." }),
  r("POST", "/v1/work/:id/graduation/preview", { body: GraduationPreviewBodySchema, response: GraduationStartSchema, extra: ["gate_required", "not_ready", "assignee_busy"], note: "202 {jobId}; poll GET /graduation." }),
  r("GET", "/v1/work/:id/graduation/observations", { response: GraduationObservationsSchema }),
  r("GET", "/v1/work/:id/graduation", { response: GraduationStatusSchema }),
  r("POST", "/v1/work/:id/graduation/confirm", { body: GraduationConfirmBodySchema, response: GraduationStatusSchema, extra: ["not_ready", "conflict", "preview_stale"] }),
  r("POST", "/v1/work/:id/graduate-direct", { body: DirectGraduateBodySchema, response: DirectGraduateResponseSchema, extra: ["not_ready", "conflict"], note: "Owner only (work-wolfpack-7RBM8p3): the owner already approved, so the set is sent and the item archived at once. `via` says where (card, work, graph); approval goes to the Record." }),
  r("GET", "/v1/work/requests", { query: ListQ, response: ApprovalListResponseSchema }),
  r("POST", "/v1/work/:id/requests", { body: CreateApprovalRequestBodySchema, response: ApprovalResponseSchema, extra: ["conflict"], note: "File an owner-approval request (archive, graduate, reassign). 409 carries details.requestId when one is already open. Files only; never acts on the item." }),
  r("POST", "/v1/work/requests/:rid/approve", { response: ApprovalResponseSchema, extra: ["conflict"] }),
  r("POST", "/v1/work/requests/:rid/reject", { body: obj({ reason: z.string().optional() }), response: ApprovalResponseSchema, extra: ["conflict"], minimal: true }),

  // Threads (M: the hub resolves the machine)
  r("GET", "/v1/threads", { query: PageQuerySchema.extend({ wolf: z.string().optional() }), response: Items(AnyThreadSummarySchema), extra: machineErrs }),
  r("POST", "/v1/threads", { body: CreateThreadBody, response: ThreadSummarySchema, extra: [...machineErrs, ...idem] }),
  r("GET", "/v1/threads/:id", { query: z.object({ limit: z.coerce.number().int().positive().optional(), before: z.string().min(1).optional() }), response: ThreadDetailSchema, extra: machineErrs, note: "The thread with its transcript; `limit` caps the messages the machine returns, `before` (a message cursor, needs `limit`) pages to earlier ones." }),
  r("PATCH", "/v1/threads/:id", { body: ThreadSettingsPatchSchema.extend({ closed: z.boolean().optional() }), response: ThreadSummarySchema, extra: [...machineErrs, "thread_closed"], note: "Settings, close (closed:true) and reopen (closed:false)." }),
  r("DELETE", "/v1/threads/:id", { response: RemoveThreadResponseSchema, extra: machineErrs }),
  r("GET", "/v1/threads/:id/focus", { response: obj({ workspace: Id.nullable(), itemId: Id.nullable() }), minimal: true, extra: machineErrs }),
  r("PUT", "/v1/threads/:id/focus", { body: obj({ workspace: Id, itemId: Id }), response: obj({ workspace: Id.nullable(), itemId: Id.nullable() }), minimal: true, extra: [...machineErrs, "thread_closed"] }),
  r("DELETE", "/v1/threads/:id/focus", { response: obj({ workspace: Id.nullable(), itemId: Id.nullable() }), minimal: true, extra: machineErrs }),
  r("POST", "/v1/threads/:id/compact", { body: CompactBodySchema, response: CompactAckSchema, extra: [...machineErrs, "busy"] }),
  r("POST", "/v1/threads/:id/abort", { body: AbortRequestSchema.omit({ threadId: true }), response: Ok, extra: machineErrs, minimal: true }),
  r("POST", "/v1/threads/:id/submit", { body: SubmitRequestSchema.extend({ threadId: z.string().optional() }), response: SubmitAckSchema, extra: [...machineErrs, "busy", "thread_closed", ...idem], note: "The thread is the path id; a body `threadId` is optional and ignored." }),
  r("POST", "/v1/threads/:id/cards/:callId/answer", { body: AnswerCardRequestSchema.omit({ threadId: true, callId: true }), response: Ok, extra: [...machineErrs, ...idem], minimal: true }),
  r("POST", "/v1/threads/:id/cards/:callId/skip", { body: SkipCardRequestSchema.omit({ threadId: true, callId: true }), response: Ok, extra: machineErrs, minimal: true }),
  // Paged (`ask`) cards: the session is kept on the wolf (drafts survive a reload and show on every device). The three saves answer wolfd's `{accepted: true}`.
  r("GET", "/v1/threads/:id/cards/:callId", { response: PendingCardSchema, extra: machineErrs, note: "The ask session: pages reached, saved page answers, bound-text drafts and the owner's note. 404 for an unknown, closed or answered card." }),
  r("PUT", "/v1/threads/:id/cards/:callId/pages/:page/draft", { body: SaveCardPageBodySchema, response: Accepted, extra: [...machineErrs, "conflict"], note: "Save one page as a draft (Next / Back); nothing reaches the agent. 409 while a submit is in flight or when `stepsKey` no longer matches." }),
  r("PUT", "/v1/threads/:id/cards/:callId/note", { body: CardNoteBodySchema, response: Accepted, extra: [...machineErrs, "conflict"], note: "The owner's note on a paged card; an empty note clears it. 409 while a submit is in flight." }),
  r("POST", "/v1/threads/:id/cards/:callId/submit", { body: SubmitCardBodySchema.extend({ note: CardNoteBodySchema.strict().optional() }), response: SubmitAckSchema, extra: [...machineErrs, "conflict"], note: "Submit every page's saved answers once. 400 names the required questions still missing; 409 for a submit already in flight or a `stepsKey` mismatch." }),
  r("POST", "/v1/threads/:id/cards/:callId/questions/:qid/text", { body: BindCardTextBodySchema, response: Accepted, extra: [...machineErrs, "conflict"], note: "Hold typed text (or images) as the free-text / Other answer of one question; not a chat message." }),
  r("GET", "/v1/threads/:id/stream", { response: null, stream: "sse", extra: machineErrs, note: "Resume is the machine's job; the hub passes Last-Event-ID through (06 §1)." }),
  r("GET", "/v1/threads/:id/children", { query: ListQ, response: Items(SubagentSummarySchema), extra: machineErrs }),
  r("GET", "/v1/threads/:id/ledger", { response: LedgerResponseSchema, extra: machineErrs, note: "A subagent thread's ledger: every message between its parent, the child and the operator, oldest first. 404 for a thread that is not a subagent." }),
  r("GET", "/v1/threads/:id/context", { response: ThreadContextSchema, extra: machineErrs, note: "Context size against the model window, compaction thresholds and history." }),
  r("GET", "/v1/threads/:id/cost", { response: ThreadCostSchema, extra: machineErrs, note: "The thread's token and cost totals from the usage ledger; `partial` is true when older ledger rows were left out. Refetch at turn end." }),
  r("GET", "/v1/threads/:id/git", { response: ThreadGitSchema, extra: machineErrs, note: "The thread page git row: branch, base, ahead/behind, dirty and changed count, last commit; {worktree: null} for a thread with no git workspace. Refetch on thread-updated or turn end (there is no git event)." }),

  // Presence
  r("GET", "/v1/presence", { response: PresenceResponseSchema, minimal: true, note: "F5-5: machines, wolves (with thread focus), consoles and hub from the one TTL store. The activity snapshot stays at GET /v1/activity/presence until F18." }),
  r("GET", "/v1/pack/health", { response: PackHealthSchema, minimal: true, note: "F17a-2: the hub, machines and wolves graded ok/degraded/down from the presence store (no probes)." }),
  r("GET", "/v1/needs-you", { query: NeedsYouQuerySchema, response: NeedsYouSchema, minimal: true, note: "Decision 0072: what waits for the owner (pending cards of every wolf, owner approvals, conflict cards), fanned out on read with a 60 s last-good cache per wolf; unreachable wolves are listed in `stale`. Oldest first, limit and cursor. Owner sees all; other scopes only what they can read." }),
  r("GET", "/v1/models", { response: ModelCatalogSchema, minimal: true, note: "F17-8: the hub's model catalog (built-in list). Not under /v1/settings: it is read-only data every scope reads, while settings are owner-edited." }),
  r("PUT", "/v1/presence/consoles/:id", { body: ConsolePresenceBodySchema, response: Ok, minimal: true, extra: ["busy"], note: "F5-5: not in 06 section 3, added by decision 0017. Token-bound row; busy when the store is full." }),

  // Graph (F17b, decision 0093): the pack structure snapshot the hub already serves; refetch it on the graph.changed event.
  r("GET", "/v1/graph", { query: obj({ workspace: z.string().optional() }), response: PackGraphSchema, note: "Structure only, scoped to what the token may see; 404 for an unknown or hidden workspace." }),

  // Activity (work-wolfpack-Oc7PlBj): the live presence snapshot and the merged history the hub already serves.
  r("GET", "/v1/activity/presence", { response: PresenceSnapshotSchema, note: "The caller's pack grouped by actor kind; a console seeds its live feed from it." }),
  r("GET", "/v1/activity/history", { query: ActivityHistoryQuerySchema, response: ActivityHistoryPageSchema, note: "Newest first; pass nextCursor back as cursor." }),

  // KB
  r("GET", "/v1/kb/entries/:id", { response: KbEntryDetailSchema }),
  r("GET", "/v1/kb/graph", { query: obj({ domain: z.string().optional() }), response: KbGraphSchema }),
  r("GET", "/v1/kb/commits", { query: KbCommitListQuerySchema, response: KbCommitListResponseSchema }),
  r("POST", "/v1/kb/match", { body: obj({ text: Id, domain: z.string().optional() }), response: obj({ matches: z.array(obj({ id: Id, score: z.number() })) }), minimal: true }),
  r("POST", "/v1/kb/search", { body: KbSearchBodySchema, response: KbSearchResponseSchema }),
  r("POST", "/v1/kb/entries/retire", { body: KbRetireRequestSchema, response: KbManageResponseSchema, note: "Owner only (403 otherwise). Without confirm: a preview, nothing written. 409 details.kind anchored when an anchored entry is retired without force." }),
  r("POST", "/v1/kb/entries/move", { body: KbMoveRequestSchema, response: KbManageResponseSchema, note: "Owner only. Preview unless confirm. A move keeps the id, also across workspaces." }),
  r("POST", "/v1/kb/entries/delete", { body: KbDeleteRequestSchema, response: KbManageResponseSchema, note: "Owner only. The purge: only a retired entry; a versions/ snapshot is kept. Preview unless confirm." }),
  r("POST", "/v1/kb/entries/restore", { body: KbRestoreRequestSchema, response: KbManageResponseSchema, note: "Owner only. Restore from retired/ (from: retired) or versions/<id>/<from>.md. 409 details.kind id_clash or anchor_clash." }),
  r("GET", "/v1/kb/entries/:id/history", { response: KbHistoryResponseSchema, note: "Versions and ledger events of the entry." }),
  r("GET", "/v1/kb/settings", { response: KbSettingsViewSchema }),
  r("PATCH", "/v1/kb/settings", { body: KbSettingsPatchSchema, response: KbSettingsViewSchema, note: "Owner only (403 for any other token). 400 when the merged values break an invariant (low < nearMiss < high)." }),
  r("GET", "/v1/kb/curation/plan", { response: KbCurationPlanSchema, note: "Read-only; no model call is made to compute it." }),
  r("GET", "/v1/kb/activity", { query: PageQuerySchema.extend({ domain: z.string().optional() }), response: KbActivityResponseSchema }),
  r("GET", "/v1/kb/domains", { query: ListQ, response: Items(NameRef), minimal: true }),
  r("GET", "/v1/kb/domains/:d", { response: NameRef, minimal: true, note: "'domains/*' in 06 §3 is the KB store only; F8 lists the sub-routes." }),

  // Memory
  r("POST", "/v1/contributions", { body: ContributionBodySchema, response: obj({ id: Id }), minimal: true, extra: [...idem, "conflict"], note: "The typed contribution (contribution.ts, decision 0081)." }),
  r("GET", "/v1/contributions", { query: PageQuerySchema.extend({ workspace: z.string().optional(), wolf: z.string().optional() }), response: Items(obj({ id: Id, workspace: Id.optional() })), minimal: true }),
  r("GET", "/v1/wolves/:name/memory/status", { response: MemoryStatusSchema, extra: machineErrs }),
  r("GET", "/v1/wolves/:name/memory/topics", { query: ListQ, response: MemoryTopicsSchema, extra: machineErrs }),
  r("GET", "/v1/wolves/:name/memory/observations", { query: ListQ, response: MemoryObservationsSchema, extra: machineErrs }),
  r("GET", "/v1/wolves/:name/memory/settings", { response: MemorySettingsViewSchema, extra: machineErrs, note: "Answers an `ETag` header: send it as `If-Match` on PATCH." }),
  r("PATCH", "/v1/wolves/:name/memory/settings", { body: MemorySettingsPatchSchema, response: MemorySettingsUpdateSchema, extra: [...machineErrs, "precondition_failed"], note: "Values only; `send`, `dailyPass` and `budget` are rejected as unknown fields (budget is written through the pack). Applies on wolf restart (answer: appliesOn). Header `If-Match` is required (the `ETag` of GET .../memory/settings, the wolf.yaml hash): missing is 400 `invalid_request`, stale is 409 `conflict` on wolfd today (412 `precondition_failed` after F18), as PATCH /v1/wolves/:name." }),
  r("GET", "/v1/wolves/:name/memory/plan", { query: ListQ, response: MemoryPlanSchema, extra: machineErrs, note: "Read-only preview of the next consolidation; no model call. `limit` and `cursor` page consolidate.topics." }),
  r("POST", "/v1/wolves/:name/memory/consolidate", { response: z.union([ConsolidateResponseSchema, ConsolidateStartedResponseSchema]), extra: [...machineErrs, "busy"], note: "200 with the counts, or 202 `{jobId}` when wolfd runs the consolidation in the background (its outcome is `lastConsolidate` in the memory status)." }),
  r("POST", "/v1/wolves/:name/memory/promote", { body: PromoteBodySchema, response: PromoteResponseSchema, extra: [...machineErrs, "busy"] }),
  r("GET", "/v1/wolves/:name/memory/topics/:id", { query: z.object({ scope: z.enum(["den", "session"]).optional() }), response: MemoryTopicSchema, extra: machineErrs, note: "One topic with its body. `scope` picks the store (default: den, then session). F17-7." }),
  r("PUT", "/v1/wolves/:name/memory/topics/:id/keep-local", { body: KeepLocalBodySchema, response: KeepLocalResponseSchema, extra: machineErrs, note: "Owner and device tokens. A keep-local session topic is never auto-promoted. F17-7." }),
  r("GET", "/v1/wolves/:name/memory/tree", { response: MemoryTreeSchema, extra: machineErrs, note: "Observation counts per feature and task (pending in the pool, archived in the last 7 days); `den` holds the untagged ones. 409 `memory_unavailable` when memory is off. Relayed to the wolf host." }),
  r("GET", "/v1/wolves/:name/memory/tree/:workId", { query: obj({ limit: z.coerce.number().int().min(1).optional() }), response: MemoryNodeObservationsSchema, extra: machineErrs, note: "The observations behind one tree node (`:workId` a feature id, a task id or `den`). `limit` caps the archived list (default 100)." }),

  // Usage
  r("GET", "/v1/usage", { query: UsageQuerySchema, response: UsagePageSchema, note: "Daily summary rows (10-usage §7). Owner and device tokens." }),
  r("GET", "/v1/usage/stats", { query: UsageStatsQuerySchema, response: UsageStatsSchema, note: "Grouped totals; by=feature waits for the work parent chain (10-usage §4)." }),
  r("POST", "/v1/usage", { body: UsageSummaryBodySchema, response: UsageSummaryAckSchema, extra: [...idem], note: "Replaces the (machine, day) summary. Owner, device, or the machine own token." }),

  // Events
  r("GET", "/v1/events", { query: EventsQuerySchema, response: null, stream: "sse", note: "Last-Event-ID resume; `stream.resync` when the cursor is stale (events.ts)." }),

  // Settings
  r("GET", "/v1/settings", { response: HubSettingsSchema }),
  r("GET", "/v1/prefs/:key", { response: PrefResponseSchema }),
  r("PUT", "/v1/prefs/:key", { body: PrefBodySchema, response: PrefResponseSchema }),
  r("GET", "/v1/graph/positions", { response: GraphPositionsResponseSchema, note: "Console graph node positions, no cap (the 32 KB pref could not hold them)." }),
  r("PUT", "/v1/graph/positions", { body: GraphPositionsBodySchema, response: GraphPositionsAckSchema, note: "Merges by node id." }),
  r("POST", "/v1/stt/token", { response: obj({ token: z.string().min(1) }), minimal: true, extra: ["not_configured"], note: "Decision 0092: a short-lived speech-to-text token; 409 not_configured when the hub has no key." }),

  // Updates
  r("GET", "/v1/updates", { response: UpdatesViewSchema, minimal: true, note: "Decision 0071: the hub and each machine with what they run and the newer release, from presence and the release manifest." }),
  r("GET", "/v1/updates/notes", { query: UpdateNotesQuerySchema, response: UpdateNotesSchema, minimal: true, note: "Decision 0071: release notes fetched by the hub (cached, time-limited); an unreachable GitHub answers status unavailable, not an error." }),

  // Identity
  r("POST", "/v1/pair", { body: PairRequestSchema, response: PairResponseSchema, extra: ["unauthenticated"] }),
  r("GET", "/v1/tokens", { query: ListQ, response: Items(DeviceSchema) }),
  r("DELETE", "/v1/tokens/:id", { response: RevokeDeviceResponseSchema }),
  r("POST", "/v1/tokens/pairing-codes", { body: MintPairingCodeRequestSchema, response: MintPairingCodeResponseSchema }),

  ...PORTED_FROM_LEGACY.map(portLegacy),

  r("GET", "/v1/registry/instances", { response: RegistryInstancesResponseSchema, minimal: true, note: "Workspace checkouts machines reported ({workspace, host, wolf, path, manifestRef}) with the host link presence." }),

  // EXTENSION POINT (F3): hub maintenance routes (export, import, rebuild status, health, ledger). F3's decision record
  // does not exist yet. Add its routes here as `r(...)` entries and extend the covered set in routes.test.ts.
];

/**
 * `METHOD /path` of the routes ported from the legacy table only so OLD clients keep working on switch day. The new SDK does not
 * call them; F18-5 part b / F18-6 delete or re-spec them. The two hub maintenance routes are new, not legacy: they need SDK ops.
 */
export const PORTED_LEGACY_ROUTE_KEYS: ReadonlySet<string> = new Set(
  PORTED_FROM_LEGACY.filter((n) => !n.startsWith("hubMaintenance")).map((n) => { const d = (LEGACY_ROUTES as Record<string, RouteDef>)[n]!; return `${d.method} ${d.path}`; }),
);

export const V1_ROUTE_KEYS = V1_ROUTES.map((x) => `${x.method} ${x.path}`);

export function findV1Route(method: string, path: string): V1Route | undefined {
  return V1_ROUTES.find((x) => x.method === method && x.path === path);
}

/** Error status for a route code, for response-conformance checks. */
export const routeErrorStatuses = (route: V1Route): number[] => route.errors.map((c) => V1_ERROR_STATUS[c]);
