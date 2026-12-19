/**
 * hubd: the pack authority. Serves the /v1 protocol's hub-scoped routes from a hub data directory. This ticket: work reads.
 * Later tickets slot into `dispatch` (work writes under the work-writer lock, claim, registry, /v1/events, ...).
 *
 * Auth: every route except POST /v1/pair needs `Authorization: Bearer <device token>` (hashes in <dataDir>/auth/tokens.json). The acting
 * identity comes from the token; nothing else (no API key, no actor header) is accepted. A worker token acts as its host and may act
 * for any active wolf the registry places on that host (see wolfActorFor).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { normalizeConsoleUrl, pairPageHtml } from "./pair-page.js";
import { INSTALL_SCRIPT } from "./install-script.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  CreateWorkRequestSchema,
  PairRequestSchema,
  MintPairingCodeRequestSchema,
  PatchWorkBatchSchema,
  SinglePatchWorkOpSchema,
  BatchPatchRequestSchema,
  RecordAppendBodySchema,
  ifNoneMatchHits,
  KbCommitRequestSchema,
  KbCommitListQuerySchema,
  KbSectionRemoveRequestSchema,
  RebuildApplyRequestSchema,
  RebuildPreviewRequestSchema,
  RebuildRestoreRequestSchema,
  KbManifestDiffRequestSchema,
  ContributionCheckBodySchema,
  ContributionReceiptsQuerySchema,
  KbMatchBodySchema,
  KbSearchBodySchema,
  KB_COMMIT_BODY_LIMIT,
  type KbCommitRequest,
  type KbCommitResponse,
  GENERIC_CODE_BY_STATUS,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  type Actor,
  type EventActor,
  type ErrorCode,
} from "@wolfpack/protocol";
import { isSafeSegment, type KbRoots } from "@wolfpack/kb/shared";
import { acquireWorkWriterLock, type WriterLock } from "@wolfpack/engine";
import { HubError, requestForbidden, v1Error } from "./errors.js";
import { createKbActivity, type KbActivity } from "./kb-activity.js";
import { DEFAULT_SOCKET_MODE, listenOnSocket, removeSocket, type SocketIdentity } from "./socket.js";
import { contributionsRoot, hubRoots } from "./layout.js";
import { createRebuildService, type RebuildService } from "./kb-rebuild.js";
import { createRebuildRequester, PreviewBusyError } from "./rebuild-requests.js";
import { loadPlanFile } from "@wolfpack/kb/librarian";
import { activity } from "./activity-tracker.js";
import { createHubHealth, createPackSummary, type HubHealth, type PackSummary } from "./health.js";
import { createCurator, curatorEmbedderFactory, curatorEngineFactory, DEFAULT_CURATOR_POLL_MS, type Curator, type CuratorOptions, type CuratorRun } from "./curator.js";
import { createEmbeddingCache, curatedTopics, matchKb, ollamaFromEnv, receiptsPage, unchangedItems, type OllamaConfig } from "./crawl-endpoints.js";
import { contributeRefusal, type RegistryWolf } from "./contribute-role.js";
import { ContributionError, readJsonObject, storeContribution } from "./contributions.js";
import {
  applyOps,
  applyPatchOps,
  applyBatch,
  holdItem,
  holdTarget,
  NOT_ASSIGNEE,
  createItem,
  createWorkWriter,
  deleteItem,
  graduateItem,
  isOwnerOnlyOp,
  normalisePatch,
  parseWolfId,
  sweepProbeFiles,
  type WorkAppendedListener,
  setRecordLimitsProvider,
} from "./work-writes.js";
import { OWNER, actorOf, createTokenStore, parsedScopeOf, scopeOfRecord, type AuthIdentity } from "./auth.js";
import { requireRouteScope } from "./scope-policy.js";
import { loadOrCreateSigningKey } from "./signing-key.js";
import { CLIENT_HEADER, checkVersionGate, LINK_RELAY_MAX_BODY, REPLAY_HEADER, PostWorkObservationsBodySchema, type ThreadRelaySettings, type ConflictPayload, type FlushWarning, type FlushWorkObservationsResponse } from "@wolfpack/protocol";
import { createWorkObservationStore } from "./work-observations.js";
import { createGraduationJobs, graduationEngine } from "./graduation-job.js";
import { WORK_ID } from "@wolfpack/work";
import { graduationHolders } from "./graduation-holders.js";
import { createPendingPromotes, type PendingPromotes } from "./pending-promotes.js";
import { GraduationConfirmBodySchema, GraduationPreviewBodySchema, type GraduationResult } from "@wolfpack/protocol";
import { fileStaleWrite, type ConflictCtx } from "./work-conflict.js";
import { gateAssignee, gateRole } from "./work-write-gate.js";
import { deleteDoc, getDoc, listDocRevisions, listDocs, putDoc } from "./workspace-docs.js";
import { IssueTokenRequestSchema, WorkspaceDocDeleteQuerySchema, WorkspaceDocPutBodySchema, WorkspaceCreateBodySchema, WorkspaceUpdateBodySchema, parseTokenScope, type ParsedTokenScope } from "@wolfpack/protocol";
import { EventEmitter } from "node:events";
import { createEventBus } from "./events.js";
import { createPresenceEvents } from "./presence-events.js";
import { createWorkspaceRoutes } from "./workspace-routes.js";
import { createUsageStore } from "./usage.js";
import { createMemoryBus, guardBus, type ActivityBus } from "./activity/bus.js";
import { createPresenceStore } from "./activity/presence.js";
import { createActivityStats } from "./activity/stats.js";
import { createKbUsage, type KbUsage } from "./kb-usage.js";
import { kbUsageReport } from "./kb-usage-report.js";
import { createActivityStore } from "./activity/store.js";
import { createActivityHistory } from "./activity/history.js";
import { createActivityDeriver } from "./activity/derive.js";
import { ACTIVITY_BODY_LIMIT, createActivityIngest } from "./activity/ingest.js";
import { listKbCommits } from "./kb-commit-list.js";
import { createKbWriter, type KbCommitFaults } from "./kb-commits.js";
import { refreshStaleDigests } from "./kb-digest-refresh.js";
import { searchKb } from "./kb-search.js";
import { createKbRevisions, type KbRetention } from "./kb-revisions.js";
import { loadWorkState, resolveWorkItem } from "@wolfpack/kb/client";
import { cachedWorkState } from "./work-state.js";
import { buildGraph } from "@wolfpack/protocol/graph";
import { createGraphCache, graphKbEntries, loadGraphWorkItems, DEFAULT_GRAPH_MAX_ENTRIES, type GraphRouteSettings } from "./graph-snapshot.js";
import { UnknownDomainError, buildKbGraph, type KbWorkSource, listDomainDirs, readKbEntry } from "@wolfpack/kb/graph";
import { createRegistry, handOffWolfWork, type RegistrySeed } from "./registry.js";
import { createPackRoutes, noLocal, type PackReply } from "./pack-routes.js";
import { createLiveState } from "./live-state.js";
import { createLinkContributions, type LinkContributions } from "./link-contributions.js";
import { createLink, type Link, type LinkTimers } from "./link.js";
import { createApprovalStore } from "./work-approvals.js";
import { OWNER_ASSIGNEE, roleCan, DEFAULT_WORKSPACE_SHAPE, type ApprovalRequest, type WorkspacePermission } from "@wolfpack/protocol";
import { readWorkspaceShape, recordLimitsOf, shapeOfSync, storedAdapterKindSync } from "./workspace-shapes.js";
import { ActivityHistoryQuerySchema, CreateApprovalRequestBodySchema, DecideRequestsBodySchema, DirectGraduateBodySchema, EventsQuerySchema, UsageQuerySchema, UsageStatsQuerySchema, UsageSummaryBodySchema, type EventScope } from "@wolfpack/protocol";
import { CommandRequestSchema, THREAD_COLOR_KEYS, ConsolePresenceBodySchema, ConsolePresenceIdSchema, INVENTORY_MAX_ENTRIES, LINK_PATH, PRESENCE_CONSOLE_BODY_MAX_BYTES, MachineKeyAckBodySchema, PackWolfSchema, V1_ROUTES, wolfForRoute } from "@wolfpack/protocol";
import { createPresence, type Presence } from "./presence.js";
import { gradePackHealth } from "./pack-health.js";
import { modelCatalog, modelQueryAllowed } from "./model-catalog.js";
import { createNeedsYou } from "./needs-you.js";
import { buildUpdatesView } from "./update-view.js";
import { createReleaseNotes } from "./release-notes.js";
import { ModelCatalogQuerySchema, GraphPositionsBodySchema, NeedsYouQuerySchema, findV1Route } from "@wolfpack/protocol";
import { UpdateNotesQuerySchema } from "@wolfpack/protocol";
import { DEFAULT_MAIN_MANIFEST_URL, DEFAULT_MANIFEST_URL, RELEASE_REPO, createManifestFetcher } from "@wolfpack/client/runtime";
import { createCommandHub, type CommandHub } from "./commands.js";
import { createStt, type SttOptions } from "./stt.js";
import { createMachineKeys, type MachineKeys } from "./machine-keys.js";
import { createPrefsStore } from "./prefs.js";
import { createGraphPositionsStore } from "./graph-positions.js";
import { createKbSettingsStore } from "./kb-settings.js";
import { MaintenanceKbRetireBodySchema, MaintenanceRebuildBodySchema, RebuildFlagsSchema, KbSettingsPatchSchema, KbRetireRequestSchema, KbMoveRequestSchema, KbDeleteRequestSchema, KbRestoreRequestSchema } from "@wolfpack/protocol";
import { createKbManage } from "./kb-manage.js";
import { declaredWorkspaces } from "./pack-file.js";
import { createRelay, type Relay } from "./services/relay/index.js";
import { createStaticHost, type StaticHost } from "./static-host.js";
import { isStaticPublicPath } from "./scope-policy.js";
import { assertIfMatch, DOMAIN_RE, etagOfItem, ifMatchOf, loadMergedWorkStateAsync, queryWorkItems, readWorkRecordFor, WORK_LIST_MAX_IDS, workEtag } from "./work-reads.js";
import { matchV1Route } from "./route-names.js";
import { IDEMPOTENCY_MISMATCH_MESSAGE, WorkIdempotency, idempotencyKeyOf, requestHash } from "./work-idempotency.js";
import { buildHubSettings } from "./settings.js";


export interface HubOptions {
  /** Test seam: replaces the archive write of a graduation (to force a failure). */
  archiveItem?: (roots: KbRoots, id: string) => void;
  dataDir: string;
  /**
   * The work-ledger writer lock of `dataDir`, when the caller already holds it (a dev sandbox takes it before it starts the hub, then
   * publishes the hub's URL in it). The hub then neither takes nor releases it: the caller releases it after close().
   */
  writerLock?: WriterLock;
  /** Where the pairing page sends the browser after a successful pair (the console's base URL; it receives the token in the URL fragment at /pair). Unset: the page just reports the token saved. */
  consoleUrl?: string;
  /** Directory of the console's static export, served at `/` with no token (static-host.ts, decision 0064). Unset: nothing is hosted. hubd env HUBD_STATIC_DIR. */
  staticDir?: string;
  /** How often the running hub checks the token file for revokes (closing their SSE streams), ms. Default 1000. */
  authPollMs?: number;
  /** Clock (ms since epoch) for pairing-code expiry and last-used stamps. Tests inject one; default Date.now. */
  now?: () => number;
  /** How long a token-store mutation waits for the cross-process lock before `busy`, ms. Default 0 (fail fast; never stall the event loop). */
  authLockWaitMs?: number;
  /** Age after which a token-store lock is considered abandoned, ms. Default 10000. */
  authLockStaleMs?: number;
  /** 0 picks an ephemeral port. Default 0. */
  port?: number;
  /** Default 127.0.0.1. */
  host?: string;
  /** Listen on this unix socket (absolute path) instead of TCP; mutually exclusive with port/host. For use behind a reverse proxy such as Caddy. */
  socketPath?: string;
  /** Socket file mode. Default 0660; any world bit is refused. */
  socketMode?: number;
  /** One-time registry seed (explicit paths only; used when the registry file does not exist yet). devices.yaml is never read. */
  registrySeed?: RegistrySeed;
  /** Max time to receive a request body, ms. Default 10000. */
  bodyTimeoutMs?: number;
  /** Longest a maintenance rebuild `wait` request holds the connection, ms. Default 600000; then it answers 202 with the job still running. */
  rebuildWaitMs?: number;
  /** Speech-to-text token mint (tests inject the key file, env and the vendor fetch). */
  stt?: SttOptions;
  /**
   * @internal TEST-ONLY seam: awaited inside the write queue before each work write runs. The queue is single-file, so a gate
   * that never resolves blocks EVERY write (and close()). Never set it in production.
   */
  writeGate?: () => Promise<void> | void;
  /** Replay buffer size of GET /v1/events (events kept for Last-Event-ID resume). Default 1000. */
  eventBufferSize?: number;
  /** `graph.changed` coalescing window per node kind on /v1/events, ms. Default 1000. */
  graphEventCoalesceMs?: number;
  /** Per-thread window for `thread.changed` (default 500 ms). */
  threadChangedCoalesceMs?: number;
  /** Max concurrent GET /v1/events streams; beyond it a new one is refused with 409 `busy` (retryable). Default 128. */
  maxEventStreams?: number;
  /** The pack this hub serves. Activity events are stamped with it and only streams of this pack receive them. Default "default" (one pack per hub today). */
  packId?: string;
  /** Activity bus adapter (default in-memory; a Redis Streams adapter slots in here). A failing adapter never affects the Work API or KB. */
  activityBus?: ActivityBus;
  /** Per-token activity ingest rate limit: sustained events/s (default 20) and burst (default 100). */
  activityRatePerSec?: number;
  activityBurst?: number;
  /** Activity store limits (settings): ids kept for dedupe (default 20000), and trailing rows of the two newest monthly files that seed that set on start (default 5000). */
  activityRecentIds?: number;
  activityTailRows?: number;
  /** Activity history page size when a request gives no limit (default 50) and its maximum (default 200). */
  activityHistoryLimit?: number;
  activityHistoryMaxLimit?: number;
  /** Where daily usage summaries live (one file per UTC day). Default <dataDir>/usage. */
  usageDir?: string;
  /** All-local hub: also read this machine ledger (e.g. ~/.wolfpack/usage) for GET /v1/usage. Unset = stored summaries only. */
  localLedgerDir?: string;
  /** Machine id for local ledger rows with no machine stamp. Default "local". */
  localMachine?: string;
  /** @internal TEST-ONLY: failure injection inside KB commits. */
  kbFaults?: KbCommitFaults;
  /** How often hubd scans the KB domain folders for direct writes (The librarian's), ms. Default 3000; 0 disables the timer (tests call scanKb). */
  kbPollMs?: number;
  /** GET /v1/graph: snapshot cache ms (cacheMs, default 5000), cached snapshots kept (cacheEntries, 16) and KB entries drawn (maxEntries, 200). */
  graph?: GraphRouteSettings;
  /** A file modified more recently than this is left for the next scan, ms. Default 1500. */
  kbSettleMs?: number;
  /** @internal TEST-ONLY: KB change log retention (default 30 days or 10,000 changes, whichever keeps more). */
  kbRetention?: KbRetention;
  /** @internal TEST-ONLY: failure injection in link contribution handling. */
  linkFaults?: { beforeSeenAdd?: () => void };
  /** @internal TEST-ONLY: one command-channel timeout for every kind, ms. */
  commandTimeoutMs?: number;
  /** Cap of stored work observations per item (default `WORK_OBSERVATIONS_CAP_DEFAULT`, 200); the oldest are dropped past it. */
  workObservationsCap?: number;
  /** @internal TEST-ONLY: how many items may hold an observation pool at once (default 500). */
  workObservationsMaxItems?: number;
  /** @internal TEST-ONLY: how long a stored graduation preview stays confirmable, ms (default 6 h). */
  graduationPreviewTtlMs?: number;
  /** @internal TEST-ONLY: how many graduation previews may be queued or running at once (default 4). */
  graduationMaxQueued?: number;
  /** TEST-ONLY: minimum gap between failed deferred-promote deliveries to one machine (default 15 s). */
  pendingPromoteRetryMs?: number;
  /** @internal TEST-ONLY: shrink the worker-link heartbeat / dead / hello timers. */
  linkTimers?: Partial<LinkTimers>;
  /** Thread relay settings (ring size, ping, stall, attachment limit, head timeout); each defaults to THREAD_RELAY_DEFAULTS in @wolfpack/protocol. */
  threadRelay?: Partial<ThreadRelaySettings>;
  /** @internal TEST-ONLY: the fetch the update manifest and release notes use (default: the global fetch). */
  updatesFetch?: typeof fetch;
  /** @internal TEST-ONLY: how often the presence store expires stale rows and fires presence.changed (ms). Default 5000. */
  presenceSweepMs?: number;
  /** Librarian inbox root the hub delivers contributions into (`<root>/<wolf>/`). Default `<dataDir>/kb/ops/contributions`; an older deployment pointed it at a librarian's `.../librarian/inbox`. Set by the `hubd` CLI from env HUBD_INBOX_ROOT (no flag). */
  inboxRoot?: string;
  /** Librarian receipts root the hub watches (`<root>/<wolf>/*.md`). Default `<dataDir>/kb/ops/receipts`. Set by the `hubd` CLI from env HUBD_RECEIPTS_ROOT (no flag). */
  receiptsRoot?: string;
  /**
   * The hub curator (KB sweep in hubd, see curator.ts). Off unless `enabled`; the hubd CLI sets it from env HUBD_CURATOR,
   * HUBD_CURATOR_POLL_MS, HUBD_CURATOR_MODELS. Refuses to start while a wolf-side sweep holds the lease or when inboxRoot is not
   * the hub's own contributions lane.
   */
  curator?: CuratorOptions;
  /** Embedding service for POST /v1/kb/match (default from env HUBD_OLLAMA_URL / HUBD_OLLAMA_MODEL; no URL = text matching only). */
  ollama?: OllamaConfig;
  /** Receipts lane poll, ms (default 3000; 0 = off). */
  receiptPollMs?: number;
  /** Resend an unacknowledged receipt after this long, ms (default 10000). */
  receiptAckTimeoutMs?: number;
  /** Per-item limit for contributions over the link, bytes (default 1 MiB). */
  linkContributionMaxBytes?: number;
  /** Bound on the persisted idempotency / delivered id sets (default 100000). */
  linkSeenMax?: number;
  /** How long an Idempotency-Key is remembered, ms (default 7 days). cli: env HUBD_IDEMPOTENCY_KEEP_DAYS. */
  idempotencyKeepMs?: number;
  /**
   * Refuse a legacy host-scoped worker token (no `scope`) with 401 and a re-pair message. Default false: legacy tokens keep working until
   * every machine is re-paired. cli: env HUBD_REFUSE_LEGACY_TOKENS=1.
   */
  refuseLegacyTokens?: boolean;
  /** Minimum `X-Wolfpack-Client` version (semver); an older client gets 426 version_mismatch. Default unset = no floor. cli: env HUBD_MIN_CLIENT_VERSION. */
  minClientVersion?: string;
}

/** Fired after a write appended to the work ledger (inside the write queue, in ledger order). The events ticket subscribes here. */
export type { WorkAppendedListener };

export interface HubServer {
  /** Subscribe to ledger appends made by work writes; returns an unsubscribe. Listener errors are swallowed (logged). */
  onWorkAppended(listener: WorkAppendedListener): () => void;
  /** Publish a `kb.changed` event (entry ids, optional domain) to /v1/events subscribers; the KB commit path calls this. */
  emitKbChanged(entryIds: string[], domain?: string): void;
  /**
   * Commit a KB batch in-process (the curator child process, actor kind `system`, uses this; over HTTP only the operator may).
   * Same validation, atomicity and kb.changed emission as POST /v1/kb/commits. A `wolf` actor rejects `forbidden`.
   */
  commitKb(actor: Actor, req: KbCommitRequest): Promise<KbCommitResponse>;
  /** Run one curator tick now (undefined when the curator is off or closing; outcome "busy" when a tick is already running). */
  runCuratorOnce(): Promise<CuratorRun | undefined>;
  /** Pause curator ticks (waits for the one in flight); returns the resume function. Used by the KB rebuild apply. */
  pauseCurator(): Promise<() => void>;
  /**
   * The bearer check `dispatch` uses, exported for the HTTP `upgrade` path (which skips dispatch). `null` = not authenticated.
   */
  authenticate(req: IncomingMessage): AuthIdentity | null;
  /** Called (id of the revoked token) when the running hub detects a revoke (token file scan, within `authPollMs`). Returns an unsubscribe. */
  onRevoke(listener: (tokenId: string) => void): () => void;
  /** Scan the KB folders now (on the KB writer queue) and record direct writes as revisions; `prune` applies retention too. Resolves when done. */
  scanKb(opts?: { settle?: boolean; prune?: boolean }): Promise<void>;
  /** The worker link (GET /v1/link): presence, closeByToken/closeByHost, sendToWolf. */
  readonly link: Link;
  readonly dataDir: string;
  readonly roots: KbRoots;
  /** Base URL once listening. */
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

export { HubError };


const PAIR_FAILS_PER_MIN = 10;
const DEVICE_MUTATIONS_PER_MIN = 10;
/** True when the token `tokenId` in `all` carries the owner flag (shared by ownerCaller and hubRevokeDevice). */
function callerIsOwner(all: readonly { id: string; isOwner?: boolean }[], tokenId: string): boolean {
  return all.some((t) => t.id === tokenId && !!t.isOwner);
}
const PAIR_LIMITER_MAX_KEYS = 10_000;
/** Requests whose bearer was a legacy host-scoped worker token refused by `refuseLegacyTokens`. */
const LEGACY_REFUSED = new WeakSet<IncomingMessage>();
const LEGACY_TOKEN_MESSAGE = "this machine's token is host-scoped and no longer accepted: re-pair the machine (wolfpack pair) to get a scoped token";

/** Requests authenticated with a bearer token -> the actor the token maps to. */
const TOKEN_ACTOR = new WeakMap<object, Actor>();
/** The token behind a token-derived actor object (same object reaches the work writer), for attribution. */
const TOKEN_INFO = new WeakMap<Actor, { tokenId: string; hostId?: string; scope?: ParsedTokenScope }>();

/**
 * The actor of a request: the one its bearer token maps to (see actorOf), or `undefined` when the request carries no verified token.
 * Nothing the client sends (headers, body) can name or change it.
 */
export function assertedActor(req: Pick<IncomingMessage, "headers">): Actor | undefined {
  return TOKEN_ACTOR.get(req);
}

/** The actor of a READ: the token's one, else the `system` default. */
export function readActor(req: Pick<IncomingMessage, "headers">): Actor {
  return assertedActor(req) ?? SYSTEM_ACTOR;
}

/**
 * The actor of a MUTATING route (work writes, claim, ...): an authenticated token is REQUIRED (400 `invalid_request` when missing; dispatch already answers 401 first).
 * `ownerOnly` (owner-only operations) additionally requires kind `operator` (403 `forbidden` otherwise).
 */
export function writeActor(req: Pick<IncomingMessage, "headers">, opts: { ownerOnly?: boolean } = {}): Actor {
  const actor = assertedActor(req);
  if (!actor) throw new HubError("invalid_request", "an authenticated token is required on this route");
  if (opts.ownerOnly && actor.kind !== "operator") throw new HubError("forbidden", "this operation is owner-only (actor kind operator)");
  return actor;
}

/** hubd's own identity for its internal jobs and unattributed reads; never accepted from a client. */
export const SYSTEM_ACTOR: Actor = { id: "system", kind: "system" };

/** Per-route request body cap; later routes (KB commits) pass their own. */
export const WORK_BODY_LIMIT = 2 * 1024 * 1024;

/**
 * Read a JSON body. Called only AFTER auth/route/actor checks (dispatch authenticates before any route case reads a body).
 * Rejects early on Content-Length, checks the running size before buffering each chunk, and gives up after `timeoutMs`.
 * An oversized or timed-out request is drained/dropped so the error response can be delivered.
 */
function readJson(req: IncomingMessage, o: { maxBytes: number; timeoutMs: number }): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    const fail = (e: HubError, drain: boolean) => {
      clearTimeout(timer);
      // Detach everything so nothing (e.g. `end`) parses the partial chunks afterwards.
      req.removeAllListeners("data");
      req.removeAllListeners("end");
      req.removeAllListeners("error");
      req.on("error", () => {}); // a late socket error must not become an unhandled 'error' event
      if (drain) req.resume();
      reject(e);
    };
    const timer = setTimeout(() => fail(new HubError("invalid_request", "timed out reading the request body"), false), o.timeoutMs);
    if (Number.isFinite(declared) && declared > o.maxBytes) return fail(new HubError("invalid_request", `request body too large (limit ${o.maxBytes} bytes)`), true);
    const chunks: Buffer[] = [];
    let n = 0;
    req.on("data", (c: Buffer) => {
      if (n + c.length > o.maxBytes) return fail(new HubError("invalid_request", `request body too large (limit ${o.maxBytes} bytes)`), true);
      n += c.length;
      chunks.push(c);
    });
    req.once("error", () => fail(new HubError("invalid_request", "request aborted"), false));
    req.once("end", () => {
      clearTimeout(timer);
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text.trim()) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new HubError("invalid_request", "body is not valid JSON"));
      }
    });
  });
}
/** Strict request bodies of the paged-ask write routes (unknown fields are refused by the hub before it relays). */
const ASK_WRITE_BODIES: Record<string, { safeParse(v: unknown): { success: true; data: unknown } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }> = {
  // The v1 route table's own body schemas: strict at the top and, for submit, in its nested `note`.
  saveCardPage: findV1Route("PUT", "/v1/threads/:id/cards/:callId/pages/:page/draft")!.body!,
  submitCard: findV1Route("POST", "/v1/threads/:id/cards/:callId/submit")!.body!,
  putCardNote: findV1Route("PUT", "/v1/threads/:id/cards/:callId/note")!.body!,
  bindCardText: findV1Route("POST", "/v1/threads/:id/cards/:callId/questions/:qid/text")!.body!,
};

function parseBody<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (r.success) return r.data;
  throw new HubError("invalid_request", r.error.issues.map((i) => `${i.path.map(String).join(".") || "body"}: ${i.message}`).join("; "));
}

/** The v1 route table by `METHOD /path`: its body schemas are what the hub checks before it relays or applies a write (decision 0106). */
const V1_BY_KEY = new Map(V1_ROUTES.map((r) => [`${r.method} ${r.path}`, r]));
/** Check a body against its route's v1 body schema; an unknown field is 400 `invalid_request`. The handlers still parse their own, looser, form. */
function checkV1Body(method: string, path: string, raw: unknown): void {
  const schema = V1_BY_KEY.get(`${method} ${path}`)?.body;
  if (schema) parseBody(schema as never, raw);
}

/** A day summary: 5000 rows of about 250 bytes, with headroom. */
const USAGE_BODY_LIMIT = 2 * 1024 * 1024;

/** An error answer (status 400 and up) with its `requestId`; a success body is returned as it is. */
function stamped(status: number, body: unknown): unknown {
  if (status < 400) return body;
  const inner = (body as { error?: unknown } | null)?.error;
  // A body that is not an envelope is passed on as it is: stamping it would make `{error: {requestId}}`.
  return inner && typeof inner === "object" ? { error: { ...inner, requestId: randomUUID() } } : body;
}

/** An answer of a keyed /v1/work write: an item-shaped body carries its `etag`, which is also the `ETag` header (quoted). */
function sendWork(res: ServerResponse, status: number, body: unknown): void {
  body = stamped(status, body);
  const etag = (body as { etag?: unknown } | null)?.etag;
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text), ...(typeof etag === "string" ? { ETag: `"${etag}"` } : {}) });
  res.end(text);
}

/** A machine command's answer: 200 is the result itself; a 409 (not_sent_*) or 504 (timeout) is an envelope with the command result under `error.details` (decision 0106). */
function sendResult(res: ServerResponse, status: number, body: unknown): void {
  if (status >= 400) body = { error: { code: GENERIC_CODE_BY_STATUS[status] ?? (status >= 500 ? "engine_error" : "invalid_request"), message: typeof (body as { message?: unknown } | null)?.message === "string" ? (body as { message: string }).message : `HTTP ${status}`, details: body } };
  body = stamped(status, body);
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

/** Every answer of 400 and up is a v1 envelope `{error: {code, message, details?}}` built by the caller (see `v1Error`); this adds its `requestId`. */
function send(res: ServerResponse, status: number, body: unknown): void {
  body = stamped(status, body);
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

/** An instance row of a host that is not online is `stale` once it was last reported this long ago. */
const INSTANCE_STALE_MS = 10 * 60_000;

export async function createHubServer(opts: HubOptions): Promise<HubServer> {
  if (opts.socketPath !== undefined && (opts.port !== undefined || opts.host !== undefined)) throw new Error("socketPath cannot be combined with port/host");
  const consoleUrl = opts.consoleUrl ? normalizeConsoleUrl(opts.consoleUrl) : undefined; // throws on a bad URL before anything starts
  const roots = hubRoots(opts.dataDir);
  setRecordLimitsProvider(roots, (workspace, kind) => recordLimitsOf(opts.dataDir, workspace, kind)); // Record caps are workspace settings (F7-5)
  mkdirSync(`${opts.dataDir}/ledger`, { recursive: true });
  // hubd is the ONLY writer of the work ledger. Take the cross-process lock before anything listens; a live second hubd on this
  // dataDir throws here (SandboxError, with a clear message).
  const heldLock = opts.writerLock;
  const ownLock = heldLock ?? acquireWorkWriterLock(opts.dataDir);
  const writerLock = { release: () => { if (!heldLock) ownLock.release(); } };
  // The write probe never climbs above <kb>/domains, so a fresh hub needs it to exist. Best effort (a read-only store already has it).
  try { mkdirSync(`${roots.kbBase}/domains`, { recursive: true }); } catch { /* read-only: nothing to create */ }
  { const n = sweepProbeFiles(roots); if (n > 0) console.error(`hubd: removed ${n} stale .probe-* file(s) from the work dirs`); } // stale .probe-* files of a crashed write probe
  const revisions = createKbRevisions({
    dataDir: opts.dataDir,
    roots,
    now: opts.now,
    retention: opts.kbRetention,
    settleMs: opts.kbSettleMs,
    pollMs: opts.kbPollMs,
    exclusive: (fn) => kbWriter!.exclusive(fn),
    onRevision: (d, rev, epoch) => linkRef?.pushKbChanged(d, rev, epoch),
  });
  let linkRef: Link | undefined; // set once the link exists; revisions recorded before that have no one to notify
  let curator: Curator | undefined;
  const DIGEST_REFRESH_DELAY_MS = 5000;
  let digestRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  // The one presence store (F5-5): link reports, console PUTs and the machine/wolf liveness all read it. `bus` is created below; onChange only runs after startup.
  let onPresenceChange: () => void = () => {};
  const presenceStore: Presence = createPresence(opts.now, () => onPresenceChange());
  /** Who caused the current request's pack write (set once the token is verified); no store = the hub itself (startup, timers). */
  const writerActor = new AsyncLocalStorage<{ actor?: EventActor }>(); // one holder per request (run), filled once the token is verified
  const manifestUrl = process.env.WOLFPACK_UPDATE_MANIFEST_URL || DEFAULT_MANIFEST_URL;
  const updateManifests = {
    stable: createManifestFetcher({ url: manifestUrl, fetch: opts.updatesFetch }),
    main: createManifestFetcher({ url: process.env.WOLFPACK_UPDATE_MAIN_MANIFEST_URL || DEFAULT_MAIN_MANIFEST_URL, fetch: opts.updatesFetch }),
  };
  const releaseNotes = createReleaseNotes({ fetch: opts.updatesFetch });
  const presenceTimer = setInterval(() => presenceStore.sweep(), opts.presenceSweepMs ?? 5000);
  presenceTimer.unref();
  const machineKeys: MachineKeys = createMachineKeys(opts.dataDir);
  const stt = createStt(opts.stt);
  const prefs = createPrefsStore(opts.dataDir);
  const graphPositions = createGraphPositionsStore(opts.dataDir);
  const usage = createUsageStore({ usageDir: opts.usageDir ?? join(opts.dataDir, "usage"), localLedgerDir: opts.localLedgerDir, localMachine: opts.localMachine });
  const kbSettings = createKbSettingsStore(opts.dataDir, { modelsFile: opts.curator?.modelsFile });
  await kbSettings.load();
  /** knowledge.enabled off: contributions and graduation are refused (design 09 §11). Reads keep working. */
  const requireKnowledge = (what: string) => {
    if (!kbSettings.effective().knowledge.enabled) throw new HubError("knowledge_disabled", `knowledge is off on this hub (knowledge.enabled): ${what} refused`);
  };
  let health: HubHealth | undefined; // started inside the start try below, stopped there if startup fails
  let rebuild: RebuildService | undefined; // set with the curator below
  // Sweep autonomy: a from=current preview through the rebuild service (same path as the admin route), then a request for the owner. Never applies.
  let hubClosing = false;
  const rebuildRequester = createRebuildRequester({
    dataDir: opts.dataDir,
    now: opts.now,
    stopped: () => hubClosing,
    preview: async (domain, started) => {
      if (!rebuild) throw new Error("the rebuild service is not up yet");
      let jobId: string;
      try {
        ({ jobId } = rebuild.preview(domain, { from: "current", applyCrossMoves: false, approvedCrossMoves: [], allowCollapse: false, allowKmeansFallback: false }));
      } catch (e) {
        if (e instanceof HubError && e.code === "conflict") throw new PreviewBusyError(e.message);
        throw e;
      }
      started();
      for (let i = 0; i < 900; i++) { // up to 30 min; the preview runs in the background job, this only polls
        if (hubClosing || !rebuild) throw new Error("hub closing");
        const job = rebuild!.list().jobs.find((j) => j.jobId === jobId);
        if (job?.state === "failed") throw new Error(job.error ?? "preview failed");
        if (job?.state === "done" && job.planId) {
          const p = loadPlanFile(join(opts.dataDir, "rebuild-plans", `${job.planId}.json`));
          return { planId: job.planId, domain, sectionIds: p.tree.map((t) => String(t.id)), assignment: p.assignment };
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
      throw new Error("preview timed out");
    },
    notify: (r) => console.log(`hubd: a rebuild is proposed for ${r.domain}: plan ${r.planId} (${r.sections} sections, ${r.entries} entries; over the split threshold: ${r.oversize.map((o) => `${o.id} (${o.count})`).join(", ")}). Review and apply it with POST /v1/admin/kb/rebuild/apply`),
  });
  let kbActivity: KbActivity | undefined; // set with the curator below (its on/off state is part of the answer)
  let kbManage: ReturnType<typeof createKbManage> | undefined;
  let kbWriter: ReturnType<typeof createKbWriter> | undefined; // taken inside the start try below, so a failed start releases it
  const writer = createWorkWriter({
    roots,
    release: () => writerLock.release(),
    gate: opts.writeGate,
    // Attribution lives on the ledger events themselves (by / tokenId / hostId); the old auth/attribution.jsonl side log is retired.
    stamp: (actor) => {
      const info = TOKEN_INFO.get(actor);
      // Truncated to the schema's limits so a long actor id can never make the ledger append fail validation.
      return { by: actor.id.slice(0, 128), ...(info ? { tokenId: info.tokenId.slice(0, 128), ...(info.hostId ? { hostId: info.hostId.slice(0, 64) } : {}) } : {}) };
    },
  });
  const domainCache = new Map<string, string>(); // work item id -> domain
  // Live pack map. One pack per hub today: `packOf` is the single place that maps a caller to its pack (multi-pack = change it here).
  const packId = opts.packId || "default"; // empty counts as unset: an empty `iss` fails the claims schema and would 500 every signed pairing
  const packOf = (_identity: AuthIdentity): string => packId;
  const activityBus = guardBus(opts.activityBus ?? createMemoryBus()); // every user of the bus (ingest, SSE attach) goes through the guard
  const presence = createPresenceStore({ now: opts.now });
  const activityStats = createActivityStats();
  const activityStore = createActivityStore({ dataDir: opts.dataDir, now: opts.now, recentMax: opts.activityRecentIds, tailRows: opts.activityTailRows });
  // A KB domain IS its workspace (pack.yaml `workspaces` keys are the declared domains, so domain id == workspace id): the workspace of a domain is itself when the pack still lists it.
  const activityHistory = createActivityHistory({
    roots,
    store: activityStore,
    workspaceOf: (domain) => ((registry.list("domains") as { name?: string }[]).some((d) => d.name === domain) ? domain : undefined),
    defaultLimit: opts.activityHistoryLimit,
    maxLimit: opts.activityHistoryMaxLimit,
  });
  /** A persisted activity record was newly appended: announce it (content-light) on /v1/events. */
  const activeThreads = new Set<string>();
  const recorded = (r: { id: string; verb: string; domain?: string; actor?: { threadId?: string; subagent?: string }; target?: { kind: string; id: string } }): void => {
    bus.emitV1("activity.recorded", { recordId: r.id, verb: r.verb, ...(r.domain ? { workspace: r.domain } : {}) }, { kind: "system", id: "hub" }, r.domain);
    // A card was raised or settled (wolfd's activity tap posts these verbs): the needs-you list changed (decision 0072).
    if (r.verb === "needs-you" || r.verb === "answered") bus.emitV1("needs-you.changed", {}, { kind: "system", id: "hub" });
    // A subagent was spawned or finished: its parent thread's child list changed (the target is the parent, the actor the child).
    if ((r.verb === "subagent-spawned" || r.verb === "subagent-finished" || r.verb === "subagent-resumed") && r.target?.kind === "thread") {
      const childId = r.actor?.threadId ?? r.actor?.subagent;
      if (childId) bus.emitV1("thread.child-updated", { threadId: r.target.id, childId, change: r.verb === "subagent-finished" ? "finished" : "spawned" }, { kind: "system", id: "hub" }, r.domain);
    }
  };
  /** Thread activity (a turn started or ended, a card raised or settled, a bind change): consoles refetch what shows it. Heartbeats are not changes: only the first thread-active of a run counts. */
  const threadActivity = (ev: { verb: string; actor: { wolf?: string; threadId?: string } }): void => {
    const tid = ev.actor.threadId;
    const wolf = ev.actor.wolf;
    if (!tid || !wolf) return;
    const key = `${wolf}/${tid}`;
    if (ev.verb === "thread-active") {
      if (activeThreads.has(key)) return;
      activeThreads.add(key);
    } else if (["thread-idle", "needs-you", "answered", "bound", "unbound", "subagent-spawned", "subagent-finished", "subagent-resumed"].includes(ev.verb)) activeThreads.delete(key);
    else return;
    bus.emitV1("thread.changed", { wolf, threadId: tid, kind: "status" }, { kind: "system", id: "hub" });
  };
  const derive = createActivityDeriver({ bus: activityBus, presence, pack: packId, now: opts.now, domainOf: (id) => domainCache.get(id), stats: activityStats, store: activityStore, onRecorded: recorded });
  const bus = createEventBus({
    bufferSize: opts.eventBufferSize,
    graphCoalesceMs: opts.graphEventCoalesceMs,
    threadChangedCoalesceMs: opts.threadChangedCoalesceMs,
    maxStreams: opts.maxEventStreams,
    // F7-7 typed work events: the item's revision after the write, the stage before the first write, and the token that caused it.
    workInfo: (ids) => {
      const out = new Map<string, { revision: string; stage: string }>();
      try {
        const all = loadWorkState(roots);
        for (const id of ids) {
          const item = all.get(id as never);
          if (item) out.set(id, { revision: String(etagOfItem(roots, item).revision), stage: String(item.stage) });
        }
      } catch (e) {
        console.error("hubd: revision lookup for events failed:", e);
      }
      return out;
    },
    initialStages: (() => {
      try { return new Map([...loadWorkState(roots)].map(([id, it]) => [id as string, String(it.stage)] as const)); } catch { return new Map<string, string>(); }
    })(),
    actorNow: () => writerActor.getStore()?.actor,
    domainOf: (ids) => {
      const out = new Map<string, string>();
      const miss = ids.filter((id) => !domainCache.has(id));
      if (miss.length > 0) {
        // Cache miss: one fold (inside the write queue) fills the cache for every item, so later batches hit.
        try {
          for (const [id, item] of loadWorkState(roots)) if (typeof item.domain === "string") domainCache.set(id as string, item.domain);
        } catch (e) {
          console.error("hubd: domain lookup for events failed:", e);
        }
      }
      for (const id of ids) {
        const d = domainCache.get(id);
        if (d) out.set(id, d);
      }
      return out;
    },
  });
  let workRevision = 0; // bumped on every landed work write; part of the KB graph cache key
  writer.onAppended(() => { workRevision++; });
  writer.onAppended(({ events }) => {
    // `work.created` is the only ledger event that carries a domain; seed the cache from it so the fold is rarely needed.
    for (const e of events) if (typeof e.domain === "string") domainCache.set(e.id, e.domain);
    try {
      bus.workAppended(events);
      bus.graphChanged(["work-item"]); // after the typed work.* frames (they keep their ids); the graph's work nodes changed, coalesced per kind
    } finally {
      for (const e of events) if (e.type === "work.deleted") domainCache.delete(e.id); // after emit: the event still reports its domain
    }
  });
  writer.onAppended((b) => derive.onLedger(b)); // activity events: after the write landed, never throws
  writer.onAppendFailed(() => bus.broadcastResync());
  const readBody = (req: IncomingMessage) => readJson(req, { maxBytes: WORK_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 });
  const writeWork = writer.write;
  let wolfActorLate: ((actor: Actor, named?: string) => Actor) | undefined; // set once the request handler (and its wolfActorFor) exists
  const workIdempotency = new WorkIdempotency(join(opts.dataDir, "link", "work-idempotency.jsonl"), { now: opts.now, keepMs: opts.idempotencyKeepMs });
  /**
   * A /v1/work write that honours `Idempotency-Key` (create, single PATCH, batch, Record). Runs `fn` in the write queue: a key already seen replays the
   * FIRST answer (before If-Match is checked, so a resend after a lost ack is not a false 409); the same key with another body is 422. Only a
   * success is stored. Scope is the acting identity, as for the legacy proxy, so keys survive an export/import.
   */
  const keyedWrite = async (req: IncomingMessage, pathname: string, actor: Actor, status: number, raw: unknown, fn: (ctx: ConflictCtx) => unknown, gate?: () => Promise<void>): Promise<{ status: number; body: unknown }> => {
    const rawKey = idempotencyKeyOf(req.headers["idempotency-key"]);
    // A worker token acts as a wolf: the key is scoped by that wolf, not the token, so a re-paired token replays and another wolf does not.
    let scope: Actor = actor;
    if (rawKey && TOKEN_INFO.get(actor)?.hostId) { const named = req.headers["x-wolf"]; scope = wolfActorLate!(actor, typeof named === "string" ? named : undefined); } // a wolf that cannot be resolved refuses the write: never fall back to the token's scope
    const key = rawKey ? JSON.stringify([scope.kind, scope.id, rawKey]) : undefined;
    const hash = requestHash(req.method ?? "", pathname, raw);
    const replayed = key !== undefined && workIdempotency.get(key) !== undefined;
    if (gate && !replayed) await gate(); // a replayed answer is returned as first given, before any gate is asked again
    return writeWork(actor, () => {
      const seen = key ? workIdempotency.get(key) : undefined;
      if (seen && seen.hash !== hash) return v1Error("idempotency_mismatch", IDEMPOTENCY_MISMATCH_MESSAGE);
      if (seen) return { status: seen.status, body: seen.body };
      const ctx: ConflictCtx = { scope: key, hash };
      const body = fn(ctx);
      if (ctx.unstored) return ctx.unstored; // a pending conflict card: returned, not stored
      if (key) workIdempotency.add(key, { status, body, hash });
      return { status, body };
    }) as Promise<{ status: number; body: unknown }>;
  };
  let registry: ReturnType<typeof createRegistry>;
  const workObservations = createWorkObservationStore({ dir: join(opts.dataDir, "work-observations"), cap: opts.workObservationsCap, maxItems: opts.workObservationsMaxItems });
  const knownWolfOrThrow = (n: string): void => {
    if (n !== OWNER_ASSIGNEE && !(registry.list("wolves") as { name: string; status?: string }[]).some((w) => w.name === n && w.status === "active")) throw new HubError("invalid_request", `unknown assignee ${JSON.stringify(n).slice(0, 80)}: not an active wolf known to this hub`);
  };
  const approvals = createApprovalStore({ archive: opts.archiveItem, roots, dataDir: opts.dataDir, idempotency: workIdempotency, inboxRoot: opts.inboxRoot ?? contributionsRoot(opts.dataDir), now: () => new Date(opts.now?.() ?? Date.now()), onGraduated: (g) => derive.onGraduation(g), knownWolf: (n) => n === OWNER_ASSIGNEE || (registry.list("wolves") as { name: string; status?: string }[]).some((w) => w.name === n && w.status === "active") });
  /** Close the open requests whose item is gone (reason "target gone"), and tell the console. Never throws. */
  const sweepOrphanRequests = (): void => {
    try {
      for (const done of approvals.closeOrphans()) bus.emit({ type: "work-request-changed", requestId: done.id, itemId: done.workId, kind: done.kind, status: done.status });
    } catch (e) { console.error(`hubd: orphan approval sweep failed: ${(e as Error).message}`); }
  };
  sweepOrphanRequests(); // once at start: requests carried over for items a cutover import dropped
  /** The domain of a work item for the typed request events (cache first, one fold otherwise). */
  const itemDomain = (id: string): string | undefined => {
    const hit = domainCache.get(id);
    if (hit) return hit;
    try { const d = loadWorkState(roots).get(id as never)?.domain; return typeof d === "string" ? d : undefined; } catch { return undefined; }
  };
  /** The hub files a conflict card (and tells the console) for a replayed stale write; one per idempotency scope. */
  const mismatchAnswer = v1Error("idempotency_mismatch", IDEMPOTENCY_MISMATCH_MESSAGE);
  /** What `fileStaleWrite` needs for a /v1/work write: a replay is an outbox resend (Wolfpack-Replay) by a worker token; a live write keeps the plain 409. */
  const filingFor = (req: IncomingMessage, actor: Actor, worker: boolean) => ({ roots, replay: worker && req.headers[REPLAY_HEADER.toLowerCase()] === "1", fileConflict: fileConflictCard, actorId: actor.id, key: idempotencyKeyOf(req.headers["idempotency-key"]) });
  const fileConflictCard = (wid: string, c: ConflictPayload, wolf: string) => {
    const had = approvals.list({ status: "pending" }).some((r) => r.conflict?.scope === c.scope);
    const r = approvals.fileConflict(wid, c, { wolf });
    if (!had) { bus.emit({ type: "work-request-changed", requestId: r.id, itemId: r.workId, kind: r.kind, status: "pending" }); bus.requestFiled(r, itemDomain(r.workId)); }
    return r;
  };
  try {
    registry = createRegistry({
      dataDir: opts.dataDir,
      seed: opts.registrySeed,
      pack: { id: packId, name: packId, owner: OWNER },
      onWrite: (e) => {
        bus.emitV1("pack.revision", e, writerActor.getStore()?.actor ?? { kind: "system", id: "hub" });
        bus.graphChanged(["machine", "wolf", "workspace"]); // inventory changed: new or retired wolf or host, workspace shape
      },
      signing: () => {
        const k = loadOrCreateSigningKey(opts.dataDir);
        return { alg: "ed25519" as const, publicKey: k.publicKeyPem, kid: k.kid };
      },
      handOff: (wolf, to, by) => writeWork(by ? { id: by, kind: "operator" } : { id: "system", kind: "system" }, () => handOffWolfWork(roots, wolf, to, by)),
    });
  } catch (e) {
    writerLock.release();
    throw e;
  }
  onPresenceChange = createPresenceEvents(presenceStore, bus);
  const liveState = createLiveState(presenceStore); // the only liveness the machine and wolf routes read
  const packRoutes = createPackRoutes(registry, opts.dataDir, liveState);
  const workspaceRoutes = createWorkspaceRoutes({ dataDir: opts.dataDir, registry, wolves: async () => (await registry.readPack())?.wolves ?? {}, onShapeChanged: (e) => bus.emitV1("workspace.shape-changed", e, writerActor.getStore()?.actor ?? { kind: "system", id: "hub" }, e.workspace) });
  await registry.idle(); // the one-shot seed into pack.yaml is done before serving
  let server!: Server;
  let port = 0;
  let socketId: SocketIdentity | undefined;
  let stopWatcher: () => void = () => {};
  let tokensFlush: () => void = () => {};
  let authenticateFn!: (req: IncomingMessage) => AuthIdentity | null;
  let kbUsageRef: KbUsage | undefined;
  let activityIngestFn!: ReturnType<typeof createActivityIngest>["ingest"];
  let link!: Link;
  let linkContrib!: LinkContributions;
  const inboxRoot = opts.inboxRoot ?? contributionsRoot(opts.dataDir);
  /** A wolf's subscribed domains from the registry (undefined when unknown), for the contribution domain_hint check. */
  const domainsOf = (wolf: string): string[] | undefined => {
    try {
      const w = registry.get("wolves", wolf) as { domains?: string[] };
      return Array.isArray(w.domains) ? w.domains : undefined;
    } catch {
      return undefined;
    }
  };
  /** The contribute role check over the live registry; shared by the route, the link frames and the curator's intake re-check. */
  const roleRefusal = (wolf: string, domain: string): string | undefined =>
    contributeRefusal((n) => { try { return { ...(registry.get("wolves", n) as RegistryWolf), roles: registry.rolesOf(n) }; } catch { return undefined; } }, wolf, domain);
  const receiptsRoot = opts.receiptsRoot ?? join(roots.opsRoot, "receipts");
  let relay!: Relay;
  const staticHost: StaticHost | undefined = opts.staticDir ? createStaticHost(opts.staticDir) : undefined;
  let commandHub!: CommandHub;
  let pendingPromotes: PendingPromotes | undefined;
  let onRevokeFn!: (l: (tokenId: string) => void) => () => void;
  const host = opts.host ?? "127.0.0.1";
  try {
    let packSummary: PackSummary | undefined; // built once the link exists (below)
    health = createHubHealth(() => packSummary?.hosts() ?? []);
    kbWriter = createKbWriter({ dataDir: opts.dataDir, roots, onChanged: (ids, domain) => { bus.emitKbChanged(ids, domain); bus.graphChanged(["kb-domain", "kb-entry"]); derive.onKb(ids, domain); }, faults: opts.kbFaults, onCommitted: (out) => revisions.record(out) });
    kbManage = createKbManage({ dataDir: opts.dataDir, roots, commit: (a, r) => kbWriter!.commit(a, r) });
    // Startup scan after KB recovery, before listening: records edits made while the hub was down (and the first-ever baseline).
    await kbWriter.exclusive(() => revisions.init());
    // Failed-redeem limiter, in memory, keyed by the socket peer address (behind a reverse proxy every client shares the proxy's
    // address; X-Forwarded-For is NOT trusted because anyone could forge it). Only failures are stored; empty entries are deleted,
    // a sweep runs every minute and the map is capped.
    const pairFailures = new Map<string, number[]>();
    const clock = () => (opts.now ?? Date.now)();
    const pairFailureCount = (addr: string, t: number): number => {
      const cur = (pairFailures.get(addr) ?? []).filter((x) => t - x < 60_000);
      if (cur.length === 0) pairFailures.delete(addr);
      else pairFailures.set(addr, cur);
      return cur.length;
    };
    const recordPairFailure = (addr: string, t: number): void => {
      // Read the CURRENT list now (not a snapshot from before the body was awaited): parallel requests must not lose counts.
      const cur = pairFailures.get(addr) ?? [];
      cur.push(t);
      pairFailures.set(addr, cur);
      if (pairFailures.size > PAIR_LIMITER_MAX_KEYS) pairFailures.delete(pairFailures.keys().next().value as string);
    };
    const sweeper = setInterval(() => {
      const t = clock();
      for (const addr of [...pairFailures.keys()]) pairFailureCount(addr, t);
    }, 60_000);
    sweeper.unref();
    const tokens = createTokenStore(opts.dataDir, opts.now, { waitMs: opts.authLockWaitMs ?? 0, staleMs: opts.authLockStaleMs }, packId);
    /** Open SSE responses per token id, so a revoke can close them. */
    const streams = new Map<string, Set<ServerResponse>>();
    const revokeListeners = new Set<(tokenId: string) => void>();
    const known = new Set<string>(tokens.ids()); // token ids seen live (file scans + authentications)
    const fireRevoked = (id: string) => {
      known.delete(id);
      for (const l of [...revokeListeners]) {
        try {
          l(id);
        } catch (e) {
          console.error("hubd: onRevoke listener failed:", e);
        }
      }
    };
    // The SSE close is the first onRevoke subscriber.
    revokeListeners.add((id) => {
      for (const r of [...(streams.get(id) ?? [])]) r.destroy();
      streams.delete(id);
    });
    const sweepRevoked = () => {
      const live = new Set(tokens.ids());
      for (const id of [...known]) if (!live.has(id)) fireRevoked(id);
      for (const id of live) known.add(id);
    };
    let stamp = tokens.stamp();
    const watcher = setInterval(() => {
      try {
        const now = tokens.stamp();
        if (now === stamp) return;
        stamp = now;
        packSummary?.labelsChanged();
        sweepRevoked();
      } catch (e) {
        console.error("hubd: token watch failed:", e);
      }
    }, opts.authPollMs ?? 1000);
    watcher.unref();
    stopWatcher = () => {
      clearInterval(watcher);
      clearInterval(sweeper);
      presence.stop();
    };
    tokensFlush = () => tokens.flush();
    /** The shared check for dispatch AND the coming HTTP `upgrade` path. */
    const legacySeen = new Set<string>(); // token ids already logged (bounded), so the warning is once per token, not per request
    function authenticate(req: IncomingMessage): AuthIdentity | null {
      const h = req.headers.authorization;
      if (typeof h === "string" && /^bearer /i.test(h)) {
        const verified = tokens.verifyFull(h.slice(7).trim());
        if (!verified) return null;
        const rec = verified.rec;
        if (rec.kind === "worker" && !rec.scope) {
          if (opts.refuseLegacyTokens) {
            if (legacySeen.size < 1000 && !legacySeen.has(rec.id)) console.warn(`hubd: refused scope-less worker token id=${rec.id} label=${JSON.stringify(rec.label).slice(0, 80)}: re-pair this machine`);
            legacySeen.add(rec.id);
            LEGACY_REFUSED.add(req);
            return null;
          }
          if (legacySeen.size < 1000 && !legacySeen.has(rec.id)) {
            legacySeen.add(rec.id);
            console.warn(`hubd: scope-less worker token used id=${rec.id} label=${JSON.stringify(rec.label).slice(0, 80)}: re-pair this machine before HUBD_REFUSE_LEGACY_TOKENS=1`);
          }
        }
        const scope = parsedScopeOf(rec);
        const actor = actorOf(rec);
        TOKEN_ACTOR.set(req, actor);
        TOKEN_INFO.set(actor, { tokenId: rec.id, ...(rec.hostId ? { hostId: rec.hostId } : {}), scope });
        known.add(rec.id);
        tokens.touch(rec.id);
        return { tokenId: rec.id, kind: rec.kind, ...(rec.hostId ? { hostId: rec.hostId } : {}), owner: rec.owner, scope, ...(rec.scope ? { explicitScope: true } : {}), ...(verified.gate ? { gate: true } : {}) };
      }
      return null;
    }
    authenticateFn = authenticate;
    onRevokeFn = (l) => {
      revokeListeners.add(l);
      return () => void revokeListeners.delete(l);
    };
    const hostOf = (wolf: string): string | undefined => {
      try {
        const w = registry.get("wolves", wolf) as { host?: string; status?: string };
        return w.status === "retired" ? undefined : w.host || undefined;
      } catch {
        return undefined;
      }
    };
    const kbUsage = createKbUsage({ file: join(opts.dataDir, "ledger", "kb-usage.json"), domains: () => (registry.list("domains") as { name: string }[]).map((d) => d.name) });
    kbUsageRef = kbUsage;
    const activityIngest = createActivityIngest({
      onEvent: (ev) => { threadActivity(ev); kbUsage.record(ev); },
      onKbSearch: (ev) => kbUsage.record(ev),
      bus: activityBus,
      presence,
      stats: activityStats,
      store: activityStore,
      onRecorded: recorded,
      pack: packId,
      wolfOnHost: (wolf, hostId) => hostOf(wolf) === hostId,
      domainReadable: (domain, hostId) => (registry.list("wolves") as { host?: string; domains?: string[]; status?: string }[]).some((w) => w.host === hostId && w.status !== "retired" && (w.domains ?? []).includes(domain)),
      now: opts.now,
      ratePerSec: opts.activityRatePerSec,
      burst: opts.activityBurst,
    });
    activityIngestFn = activityIngest.ingest;
    linkContrib = createLinkContributions({
      knowledgeEnabled: () => kbSettings.effective().knowledge.enabled,
      domainsOf,
      roleRefusal,
      dataDir: opts.dataDir,
      inboxRoot,
      receiptsRoot,
      hostOf,
      send: (h, f) => link.sendToHost(h, f),
      receiptPollMs: opts.receiptPollMs,
      receiptAckTimeoutMs: opts.receiptAckTimeoutMs,
      maxItemBytes: opts.linkContributionMaxBytes,
      seenMax: opts.linkSeenMax,
      faults: opts.linkFaults,
    });
    link = createLink({ authenticate, machineInPack: (h) => (registry.list("hosts") as { name: string }[]).some((x) => x.name === h), refusalOf: (req) => (LEGACY_REFUSED.has(req) ? { message: LEGACY_TOKEN_MESSAGE, reason: "repair_required" } : undefined), registry, timers: opts.linkTimers, onHello: (h, hello) => { if (hello.pubkey) void machineKeys.observe(h, hello.pubkey).catch((e) => console.error(`hubd: recording machine key for ${h} failed: ${(e as Error).message}`)); }, onReport: (h, m, entries, wolves) => { presenceStore.report(h, m, entries.slice(0, INVENTORY_MAX_ENTRIES), wolves); void pendingPromotes?.deliver(h); }, onRelayFrame: (h, e, f) => relay.onFrame(h, e, f), onDown: (h, e, dead) => { relay.onDown(h, e, dead); commandHub.onDown(h, e); }, onCommandResult: (h, e, f) => commandHub.onResult(h, e, f), contributions: { onContribute: (h, f) => linkContrib.onContribute(h, f), onReceiptAck: (h, id) => linkContrib.onReceiptAck(h, id) } });
    linkRef = link;
    link.onPresence((h, p) => presenceStore.setLink(h, p === "online"));
    link.onPresence((h, p) => p === "online" && linkContrib.onHostOnline(h));
    link.onPresence((h, p) => { if (p === "online") void pendingPromotes?.deliver(h, { force: true }); }); // F9d: a machine that comes back takes the promotes it missed
    packSummary = createPackSummary({
      hosts: () => registry.list("hosts") as { name: string }[],
      wolves: () => registry.list("wolves") as { name: string; host?: string; status?: string }[],
      presence: (h) => link.presence(h),
      machine: (h) => link.machine(h),
      commands: (h) => link.commands(h),
      // A host's label is its newest worker token's label (operator `--label`, else the hostname workerd sent when pairing).
      labels: () => new Map(tokens.list().filter((t) => t.kind === "worker" && t.hostId && t.label).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((t) => [t.hostId!, t.label] as const)),
      now: opts.now,
    });
    link.onPresence((h) => packSummary?.presenceChanged(h));
    registry.onChange(() => packSummary?.registryChanged());
    // Scoped tokens follow the pack: a wolf or machine scope must fit it at issue and redeem, and a retired or removed one loses its tokens.
    const scopeFits = (p: ParsedTokenScope): boolean => {
      const hosts = new Set((registry.list("hosts") as { name: string }[]).map((h) => h.name));
      if (p.kind === "machine") return hosts.has(p.machine);
      if (p.kind !== "wolf") return true;
      const w = (registry.list("wolves") as { name: string; host?: string; status?: string }[]).find((x) => x.name === p.wolf);
      return !!w && w.status === "active" && w.host === p.machine && hosts.has(p.machine);
    };
    tokens.setScopeCheck((scope) => {
      const p = parseTokenScope(scope);
      if (!p) throw new HubError("invalid_request", "scope must be owner, device, wolf:<name>@<machine> or machine:<id>");
      if (!scopeFits(p)) throw new HubError("invalid_request", p.kind === "wolf" ? `wolf ${p.wolf} is not an active wolf of machine ${p.machine} in the pack` : `machine ${(p as { machine: string }).machine} is not in the pack`);
    });
    registry.onChange(() => {
      try {
        const goneIds = tokens.revokeWhere((t) => {
          const p = t.scope ? parseTokenScope(t.scope) : undefined;
          return !!p && (p.kind === "wolf" || p.kind === "machine") && !scopeFits(p);
        });
        for (const id of goneIds) fireRevoked(id); // closes open SSE streams and links of the revoked token now
        if (goneIds.length) console.log(`hubd: revoked ${goneIds.length} scoped token(s) whose wolf or machine left the pack`);
      } catch (e) {
        console.error(`hubd: revoking scoped tokens failed: ${(e as Error).message}`);
      }
    });
    // Publish the PUBLIC half of the signing key (and its kid) into pack.yaml, once: a second start changes nothing (decision 0016).
    try {
      const k = tokens.publicKey();
      await registry.mutatePack((cur) => (cur.signing?.publicKey === k.publicKeyPem && cur.signing.kid === k.kid ? { next: undefined, out: undefined } : { next: { ...cur, signing: { alg: "ed25519" as const, publicKey: k.publicKeyPem, kid: k.kid } }, out: undefined }));
    } catch (e) {
      // Not fatal: the hub verifies signed tokens with the public half of auth/signing-key.json (auth.ts), never with pack.yaml `signing`; the pack copy is only for machines that cache it.
      console.error(`hubd: could not publish the signing key into pack.yaml: ${(e as Error).message}`);
    }
    commandHub = createCommandHub({ presence: (h) => link.presence(h), advertised: (h) => link.commands(h), epoch: (h) => link.epoch(h), send: (h, f) => link.sendToHost(h, f), timeoutMs: opts.commandTimeoutMs });
    pendingPromotes = createPendingPromotes({ dataDir: opts.dataDir, now: () => new Date(opts.now?.() ?? Date.now()), run: (h, r) => commandHub.run(h, r), wolvesOf: (h) => (registry.list("wolves") as { name: string; host?: string }[]).filter((w) => w.host === h).map((w) => w.name), log: (m) => console.error(m), ...(opts.pendingPromoteRetryMs !== undefined ? { retryMs: opts.pendingPromoteRetryMs } : {}) });
    await pendingPromotes.load();
    /** F9d: the item graduated. Announce it, and note the promote its holder machine owes (delivered now if the machine is up, else when it reports in; decision 0088). Never delays or fails the approval. */
    const announceGraduated = (itemId: string, contributionIds: string[], domain: string | undefined): void => {
      bus.workGraduated({ itemId, contributionIds }, domain);
      workRevision++; bus.graphChanged(["work-item"]); // bust the graph cache (its key holds workRevision) and tell consoles
      try {
        const assignee = (loadWorkState(roots).get(itemId as never) as { assignee?: string } | undefined)?.assignee;
        for (const h of graduationHolders(assignee, OWNER_ASSIGNEE, registry.list("wolves") as { name: string; host?: string }[])) {
          void pendingPromotes?.record({ itemId, wolf: h.wolf, host: h.host, ...(domain ? { domain } : {}) });
        }
      } catch (e) { console.error(`hubd: could not note the promote for ${itemId}: ${(e as Error).message}`); }
    };
    relay = createRelay({ onThreadEvent: (wolf, threadId, type) => { if (type === "turn-start" || type === "turn-end" || type === "message") bus.emitV1("thread.changed", { wolf, threadId, kind: type === "message" ? "message" : "turn" }, { kind: "system", id: "hub" }); }, link, registry, bodyTimeoutMs: opts.bodyTimeoutMs, thread: opts.threadRelay });
    // Decision 0072: needs-you is built on read (fan-out over the relay collector, approvals store), with a 60 s last-good cache per wolf.
    /** A wolf's thread list: the v1 page {items,next}, or the legacy {threads} of an older wolfd. */
    const threadList = (b: unknown): unknown[] => { const o = b as { items?: unknown; threads?: unknown } | null; return Array.isArray(o?.items) ? o.items : Array.isArray(o?.threads) ? o.threads : []; };
    const needsYou = createNeedsYou({
      readWolves: async () => {
        const r = await relay.readWolves((w) => [`/v1/wolves/${encodeURIComponent(w)}/cards`, "/v1/threads"]);
        const answers = new Map<string, { cards: unknown[]; threads: unknown[] }>();
        for (const [name, b] of r.answers) answers.set(name, { cards: (b[0] as { cards?: unknown[] } | null)?.cards ?? [], threads: threadList(b[1]) });
        return { answers, unavailable: r.unavailable, wolves: r.wolves };
      },
      pendingRequests: () => approvals.list({ status: "pending" }),
      existing: (ids) => {
        try { const all = loadWorkState(roots); return new Set(ids.filter((id) => all.has(id as never))); } catch { return new Set(ids); }
      },
      titleOf: (ids) => {
        const out = new Map<string, string>();
        try { const all = loadWorkState(roots); for (const id of ids) { const t = (all.get(id as never) as { title?: unknown } | undefined)?.title; if (typeof t === "string" && t) out.set(id, t); } } catch { /* a missing title is shown as the id */ }
        return out;
      },
      now: opts.now,
    });
    /** F7-8: ask the assignee's machine to push its pooled observations for `itemId`, then report what the hub holds. A machine that cannot answer is a warning, never an error. */
    async function flushObservations(itemId: string): Promise<FlushWorkObservationsResponse> {
      const item = loadWorkState(roots).get(itemId as never) as { assignee?: string } | undefined;
      if (!item) throw new HubError("not_found", `no work item ${itemId}`);
      const before = await workObservations.read(itemId);
      const warn = (code: FlushWarning["code"], message: string): FlushWorkObservationsResponse => ({ flushed: 0, stored: before.observations.length, warning: { code, message, pending: before.pending } });
      const wolf = item.assignee;
      if (!wolf || wolf === OWNER_ASSIGNEE) return warn("no_assignee", "the item has no wolf assignee to flush");
      const host = (registry.list("wolves") as { name: string; host?: string }[]).find((w) => w.name === wolf)?.host;
      if (!host) return warn("wolf_offline", `wolf ${wolf} is not on a connected machine; its pending observations stay with it`);
      const out = await commandHub.run(host, { kind: "observations.flush", args: { workId: itemId, wolf } });
      const after = await workObservations.read(itemId);
      const done = (flushed: number): FlushWorkObservationsResponse => ({ flushed, stored: after.observations.length });
      if (out.body.ok) return done(Math.max(0, Number((out.body.data as { pushed?: unknown } | undefined)?.pushed) || 0));
      const w = (code: FlushWarning["code"], message: string): FlushWorkObservationsResponse => ({ flushed: 0, stored: after.observations.length, warning: { code, message, pending: after.pending } });
      switch (out.body.code) {
        case "not_sent_offline": return w("wolf_offline", `the machine of wolf ${wolf} is offline; its pending observations stay with it`);
        case "timeout": return w("flush_timeout", `the machine of wolf ${wolf} did not answer in time; the flush may still land`);
        case "not_sent_unsupported": return w("flush_unsupported", `the machine of wolf ${wolf} cannot flush observations (update its workerd)`);
        default: return w("flush_failed", out.body.message ?? "the flush failed");
      }
    }
    revokeListeners.add((id) => link.closeByToken(id));
    /** F7-9: the graduation job. Busy detection asks the assignee's machine; anything but a clear yes is "not busy", with a warning on the status. */
    const graduationJobs = createGraduationJobs({
      roots, dataDir: opts.dataDir, now: () => new Date(opts.now?.() ?? Date.now()), ttlMs: opts.graduationPreviewTtlMs, maxQueued: opts.graduationMaxQueued,
      onSettled: (itemId, status) => bus.graduationUpdated({ itemId, status }, itemDomain(itemId)),
      clearObservations: async (ids) => { for (const i of ids) await workObservations.clear(i); },
      settings: () => kbSettings.effective().graduation,
      engine: (tier) => (opts.curator?.createEngine ? opts.curator.createEngine() : graduationEngine(tier, opts.curator?.modelsFile)),
      lane: async () => (curator ? curator.pause() : () => undefined),
      flush: (id) => flushObservations(id),
      observations: workObservations,
      busy: async (itemId, wolf) => {
        if (wolf === OWNER_ASSIGNEE) return { busy: false };
        const host = graduationHolders(wolf, OWNER_ASSIGNEE, registry.list("wolves") as { name: string; host?: string }[])[0]?.host;
        if (!host) return { busy: false, warning: `wolf ${wolf} is offline (no machine): its live thread was not checked` };
        const out = await commandHub.run(host, { kind: "graduation.busy", args: { workId: itemId, wolf } });
        if (out.body.ok) { const r = out.body.data as { busy?: boolean; reason?: string } | undefined; return { busy: r?.busy === true, ...(r?.reason ? { reason: r.reason } : {}) }; }
        switch (out.body.code) {
          case "not_sent_offline": return { busy: false, warning: `the machine of wolf ${wolf} is offline: its live thread was not checked` };
          case "timeout": return { busy: false, warning: `the machine of wolf ${wolf} did not answer the busy check in time` };
          case "not_sent_unsupported": return { busy: false, warning: `the machine of wolf ${wolf} cannot report a busy thread (update its workerd)` };
          default: return { busy: false, warning: `busy check failed: ${out.body.message ?? "unknown"}` };
        }
      },
    });
    /**
     * The wolf a request acts as. Operator/console tokens: the token's actor, unchanged. Worker token: the token's actor is its HOST, so it
     * may act for any ACTIVE wolf the registry places on that host (`named`, or the host's only active wolf when none is named; several = 400); a wolf on
     * another host, an unregistered or retired wolf is 403 `forbidden`.
     */
    /** The role table decides a wolf's authority on a workspace (decision 0027); refused with request_forbidden, the code a wolf sees on owner-only work routes. */
    function requireRole(wolf: string, workspace: string, permission: WorkspacePermission, what: string): void {
      const roles = registry.rolesOf(wolf);
      const role = roles && Object.hasOwn(roles, workspace) ? roles[workspace] : undefined;
      if (role === undefined || !roleCan(role, permission)) throw requestForbidden(`${role ? `the ${role} role` : "no role"} on workspace ${JSON.stringify(workspace.slice(0, 60))} cannot ${what}`);
    }
    /**
     * A worker token's item write on /v1/work (work-wolfpack-AuW1yc4): the same rules as the legacy proxy (work-write-gate.ts), per item touched.
     * The wolf is X-Wolf or the host's only active wolf. Called inside the write queue after the idempotency replay check, so a refusal is not stored.
     * Owner/console tokens pass untouched. An item that does not exist is left to the handler's not_found.
     */
    function gateWorkerWrites(req: IncomingMessage, tokenActor: Actor, entries: { id: string; ops: Parameters<typeof gateAssignee>[2] }[]): void {
      if (!TOKEN_INFO.get(tokenActor)?.hostId) return; // a worker token (host-bound); owner and console tokens are never asked
      const named = req.headers["x-wolf"];
      const wolf = wolfActorFor(tokenActor, typeof named === "string" ? named : undefined).id;
      for (const e of entries) {
        const item = loadWorkState(roots).get(e.id as never);
        if (!item) continue;
        gateRole(registry.rolesOf(wolf), wolf, item.domain, "write-items");
        gateAssignee(item, wolf, e.ops);
      }
    }
    /** A worker's archive follows the workspace gate: `owner` means file a request, not write (as on the proxy). Before the queue: reads the shape file. */
    async function gateWorkerArchive(tokenActor: Actor, entries: { id: string; ops: { op: string }[] }[]): Promise<void> {
      if (!TOKEN_INFO.get(tokenActor)?.hostId) return;
      for (const e of entries) {
        if (!e.ops.some((o) => o.op === "archive")) continue;
        const item = loadWorkState(roots).get(e.id as never);
        if (!item) continue;
        const gates = (await readWorkspaceShape(opts.dataDir, String(item.domain)).catch(() => undefined))?.gates ?? DEFAULT_WORKSPACE_SHAPE.gates;
        if (gates.archive === "owner") throw requestForbidden("this workspace needs the owner to approve this; file an approval request (POST /v1/work/:id/requests) instead");
      }
    }
    function wolfActorFor(actor: Actor, named?: string): Actor {
      const info = TOKEN_INFO.get(actor);
      if (!info?.hostId) return actor;
      const wolves = registry.list("wolves") as { name: string; host?: string; status?: string }[];
      // A wolf-scoped token acts as its own wolf and no other (06 section 5); a machine-scoped or legacy host token as any active wolf of its machine.
      const own = info.scope?.kind === "wolf" ? info.scope.wolf : undefined;
      if (own !== undefined && named !== undefined && named !== own) throw new HubError("forbidden", `this wolf token cannot act for wolf ${JSON.stringify(String(named)).slice(0, 60)}`);
      let wolf = named ?? own;
      if (wolf === undefined) {
        const mine = wolves.filter((w) => w.host === info.hostId && w.status === "active");
        if (mine.length > 1) throw new HubError("invalid_request", "this host has several active wolves: name the one this request acts for");
        if (mine.length === 0) throw new HubError("forbidden", "this worker host has no active wolf to act for");
        wolf = mine[0]!.name;
      }
      const w = wolves.find((x) => x.name === wolf);
      if (!w || w.status !== "active" || w.host !== info.hostId) throw new HubError("forbidden", `this worker host cannot act for wolf ${JSON.stringify(String(wolf)).slice(0, 60)}`);
      const out: Actor = { id: wolf, kind: "wolf" };
      TOKEN_INFO.set(out, info);
      return out;
    }
    wolfActorLate = wolfActorFor;
    /** The optional `{wolf}` a worker token's claim/unclaim names. Read whenever a body is present (Content-Length > 0 or Transfer-Encoding set; same cap as other JSON bodies); invalid JSON is 400. */
    async function namedWolf(req: IncomingMessage, actor: Actor): Promise<string | undefined> {
      if (!TOKEN_INFO.get(actor)?.hostId) return undefined;
      const hasBody = Number(req.headers["content-length"]) > 0 || req.headers["transfer-encoding"] !== undefined;
      if (!hasBody) return undefined;
      const b = await readBody(req);
      if (b === undefined || b === null) return undefined;
      if (typeof b !== "object" || Array.isArray(b)) throw new HubError("invalid_request", "body must be a JSON object");
      const w = (b as { wolf?: unknown }).wolf;
      if (w !== undefined && typeof w !== "string") throw new HubError("invalid_request", "wolf must be a string");
      return w;
    }

    /** The wolf a receipts/check request is about: query `wolf`, else (worker token) the host's only active wolf; an operator must name it. */
    function receiptWolf(req: IncomingMessage, url: URL): string {
      const named = url.searchParams.get("wolf") ?? undefined;
      const actor = writeActor(req);
      if (TOKEN_INFO.get(actor)?.hostId) return wolfActorFor(actor, named).id; // worker: only an active wolf of its host
      if (actor.kind === "wolf") {
        if (named !== undefined && named !== actor.id) throw new HubError("forbidden", "a wolf may only read its own contributions");
        return actor.id;
      }
      if (named === undefined) throw new HubError("invalid_request", "name the wolf (query wolf=<name>)");
      if (!isSafeSegment(named) || !/^[a-z0-9][a-z0-9._-]*$/.test(named)) throw new HubError("invalid_request", "bad wolf name");
      return named;
    }

    /** The KB domains `id` may read: undefined = all (console/operator/browser identities); a worker token: the domains its host's active wolves subscribe to. */
    function readableDomains(id: AuthIdentity): Set<string> | undefined {
      if (id.kind !== "worker") return undefined;
      const out = new Set<string>();
      for (const w of registry.list("wolves") as { host?: string; domains?: string[]; status?: string }[]) {
        if (id.hostId !== undefined && w.host === id.hostId && w.status === "active") for (const d of w.domains ?? []) out.add(d);
      }
      return out;
    }
    const kbMatchCache = createEmbeddingCache();
    /** The query parameters GET /v1/work knows (`workspace` is the v1 name of `domain`); anything else is a 400. */
    const WORK_LIST_PARAMS: ReadonlySet<string> = new Set(["domain", "workspace", "ids", "stage", "assignee", "partOf", "kind", "area", "fields", "archived", "graduated", "limit", "cursor"]);

    /** KB sync reads: a worker token sees only the domains its host's wolves subscribe to; console/browser tokens see all. */
    function requireKbDomain(id: AuthIdentity | undefined, domain: string): void {
      if (!id || id.kind !== "worker") return;
      // Active wolves only, the same set as readableDomains: a paused or retired wolf's domain is not readable.
      if (!readableDomains(id)?.has(domain)) throw new HubError("forbidden", `this worker is not subscribed to KB domain ${domain.slice(0, 60)}`);
    }

    /** Domains this caller may read: every domain of the hub's KB copy for console/browser/owner tokens; a worker token only its host's subscribed ones. */
    function readableKbDomains(id: AuthIdentity | undefined): string[] {
      const all = listDomainDirs(roots.kbBase);
      if (!id || id.kind !== "worker") return all;
      return all.filter((d) => { try { requireKbDomain(id, d); return true; } catch { return false; } });
    }
    const kbGraphCache = new Map<string, { at: number; body: string }>();
    const KB_GRAPH_TTL_MS = 30_000; // safety net: a write path that skips the work revision still shows within this
    /**
     * The graph of the hub's read-only KB copy for `domains`, cached on the per-domain KB revisions AND the work revision
     * (bumped on every work write; work files are not KB revisions, so without it a changed work item stayed stale), for at most 30 s.
     */
    let kbGraphFallbackLogged = false;
    const kbGraphInflight = new Map<string, Promise<string>>();
    function kbGraphBody(domains: string[], domain: string | undefined, archivedWork: boolean): Promise<string> {
      const rev0 = domains.map((d) => { try { const h = revisions.head(d); return `${d}:${h.epoch}:${h.revision}`; } catch { return d; } }).join(",");
      const k0 = JSON.stringify([domains, domain ?? null, archivedWork, rev0, workRevision]);
      let p = kbGraphInflight.get(k0); // concurrent misses for one key share one build
      if (!p) { p = kbGraphBodyBuild(domains, domain, archivedWork).finally(() => kbGraphInflight.delete(k0)); kbGraphInflight.set(k0, p); }
      return p;
    }
    async function kbGraphBodyBuild(domains: string[], domain: string | undefined, archivedWork: boolean): Promise<string> {
      const rev = domains.map((d) => { try { const h = revisions.head(d); return `${d}:${h.epoch}:${h.revision}`; } catch { return d; } }).join(",");
      const key = JSON.stringify([domains, domain ?? null, archivedWork, rev, workRevision]);
      const now = (opts.now ?? Date.now)();
      const hit = kbGraphCache.get(key);
      if (hit !== undefined && now - hit.at < KB_GRAPH_TTL_MS) return hit.body;
      // The work comes from the hub's merged work state (KB files plus the ledger), not the KB copy's files: those are a stale export
      // that never carries the archived or graduated flags. The reads are mtime-cached, and a failed read falls back to the files.
      let work: KbWorkSource[] | undefined;
      try {
        work = [];
        for (const d of domain ? [domain] : domains) {
          for (const i of (await loadMergedWorkStateAsync(roots, d)).values()) work.push({
            id: i.id as string, domain: d, title: i.title, kind: i.kind as string, stage: i.stage as string,
            archived: i.archived === true, graduated: i.graduated ?? null,
            partOf: (i.partOf as string | null) ?? null, dependsOn: (i.dependsOn ?? []) as string[], assignee: i.assignee as string, updated: i.updated as string,
          });
        }
      } catch (e) {
        work = undefined;
        if (!kbGraphFallbackLogged) { kbGraphFallbackLogged = true; console.error(`hubd: kb graph: work state unreadable, falling back to the KB copy's work files: ${(e as Error).message}`); }
      }
      const body = JSON.stringify(buildKbGraph(roots, { declared: declaredWorkspaces(opts.dataDir), onlyDomains: domains, ...(domain ? { domain } : {}), archivedWork, ...(work ? { work } : {}) }));
      if (kbGraphCache.size >= 16) kbGraphCache.delete(kbGraphCache.keys().next().value as string);
      kbGraphCache.set(key, { at: now, body });
      return body;
    }

    const graphCache = createGraphCache(opts.graph ?? {}, () => (opts.now ?? Date.now)());
    /**
     * The pack structure snapshot for GET /v1/graph. `workspace` narrows to one workspace; a worker token sees only the workspaces its host's
     * wolves subscribe to, the wolves on its own host, and that host. A workspace the caller may not see answers exactly like one that does not exist.
     */
    /** counts.git / counts.folder only for an explicit adapter: a workspace with no stored shape says nothing. */
    const adapterMarks = (kind: string | undefined): { git?: true; folder?: true } => (kind === "git" ? { git: true } : kind === "folder" ? { folder: true } : {});
    async function graphBody(id: AuthIdentity | undefined, workspace: string | undefined): Promise<string> {
      const pack = await registry.readPack();
      const worker = id?.kind === "worker";
      let visible = worker ? readableKbDomains(id) : [...new Set<string>([...listDomainDirs(roots.kbBase), ...Object.keys(pack?.workspaces ?? {})])].sort();
      if (workspace !== undefined) {
        if (!visible.includes(workspace)) throw new HubError("not_found", "workspace not found");
        visible = [workspace];
      }
      const rev = visible.map((d) => { try { const h = revisions.head(d); return `${d}:${h.epoch}:${h.revision}`; } catch { return d; } }).join(",");
      const key = JSON.stringify([worker ? ["worker", id?.hostId ?? null] : "all", visible, rev, workRevision, pack?.revision ?? null]);
      return graphCache.get(key, () => {
        const shown = new Set(visible);
        const wolves = (registry.list("wolves") as { name: string; host?: string; domains?: string[]; status?: string }[])
          .filter((w) => w.status !== "retired" && w.host !== undefined && (!worker || w.host === id?.hostId) && (workspace === undefined || (w.domains ?? []).includes(workspace)));
        const machineIds = new Set(wolves.map((w) => w.host as string));
        if (!worker && workspace === undefined) {
          for (const h of registry.list("hosts") as { name: string }[]) machineIds.add(h.name);
          for (const m of Object.keys(pack?.machines ?? {})) machineIds.add(m);
        }
        if (worker && id?.hostId !== undefined) machineIds.add(id.hostId);
        const kb = visible.length === 0 ? undefined : buildKbGraph(roots, { declared: declaredWorkspaces(opts.dataDir), onlyDomains: visible });
        const entries = (kb?.nodes ?? []).filter((n) => n.kind === "entry" && n.domain !== undefined).map((n) => ({ id: n.id.slice(4), domain: n.domain as string, title: n.label, ...(n.updated ? { updated: n.updated } : {}) }));
        return JSON.stringify(buildGraph({
          pack: pack?.pack.id ?? "pack",
          at: (opts.now ?? Date.now)(),
          machines: [...machineIds].sort().map((m) => ({ id: m })),
          workspaces: [...shown].sort().map((w) => ({ id: w, ...adapterMarks(storedAdapterKindSync(opts.dataDir, w)), ...(pack?.workspaces?.[w]?.label ? { label: pack.workspaces[w]!.label } : {}) })),
          wolves: wolves.map((w) => ({ name: w.name, machine: w.host as string, workspaces: (w.domains ?? []).filter((d) => shown.has(d)) })),
          threads: [], // the hub keeps no thread inventory; thread nodes arrive from the client's live layer
          kbEntries: graphKbEntries(entries, opts.graph?.maxEntries ?? DEFAULT_GRAPH_MAX_ENTRIES),
          workItems: loadGraphWorkItems(queryWorkItems(roots, visible, { includeArchived: false }).items, (opts.now ?? Date.now)(), opts.graph?.workTouchedDays),
        }));
      });
    }

    /** Device management is an ALLOWLIST: console and browser tokens only (a worker token, or any future kind, gets 403). Returns the verified identity. */
    function deviceCaller(identity: AuthIdentity | undefined): AuthIdentity & { tokenId: string } {
      if (!identity || (identity.kind !== "console" && identity.kind !== "browser")) throw new HubError("forbidden", "only a console or browser token can manage devices");
      if (!identity.tokenId) throw new Error("invariant: an authenticated identity always carries its token id"); // a 500, never a silent fallback
      return { ...identity, tokenId: identity.tokenId };
    }
    /** Decide one request (shared by the single and batch routes). Runs inside writeWork; throws HubError. */
    function decideRequestOnce(rid: string, action: "approve" | "reject", by: { actor: string; device: string }, reason?: string) {
      if (action === "approve") {
        // A reassign lands only on a wolf that may write items on the workspace (owner-reserved `owner` excepted).
        const pending = approvals.get(rid);
        const subject = pending.kind === "reassign" ? loadWorkState(roots).get(pending.workId as never) : undefined;
        if (subject && pending.target && pending.target !== OWNER_ASSIGNEE) {
          const roles = registry.rolesOf(pending.target);
          const role = roles && Object.hasOwn(roles, String(subject.domain)) ? roles[String(subject.domain)] : undefined;
          if (role === undefined || !roleCan(role, "write-items")) throw new HubError("invalid_request", `wolf ${JSON.stringify(pending.target).slice(0, 60)} has no role that writes items on workspace ${JSON.stringify(String(subject.domain)).slice(0, 60)}`);
        }
      }
      return action === "approve" ? approvals.approve(rid, by) : approvals.reject(rid, by, reason);
    }
    /** Events after a decision: request changed, requestDecided, graduate-job clear and work-graduated. */
    async function announceRequestDecided(done: ReturnType<typeof decideRequestOnce>) {
      bus.emit({ type: "work-request-changed", requestId: done.id, itemId: done.workId, kind: done.kind, status: done.status });
      const doneDomain = itemDomain(done.workId);
      bus.requestDecided(done, doneDomain);
      if (done.kind === "graduate" && done.status === "approved") await graduationJobs.clear(done.workId).catch(() => undefined);
      workRevision++; bus.graphChanged(["work-item"]); // a decision changes the graph: bust the cache, tell consoles
      if (done.kind === "graduate" && done.status === "approved") announceGraduated(done.workId, (done.preview?.contributions ?? []).map((c) => c.id), doneDomain);
    }
    /** Owner-only calls: the caller must be a console/browser token flagged isOwner (set on the host CLI). Else 403. */
    function ownerCaller(identity: AuthIdentity | undefined): AuthIdentity & { tokenId: string } {
      const caller = deviceCaller(identity);
      if (!callerIsOwner(tokens.list(), caller.tokenId)) throw new HubError("forbidden", "only an owner device can do this");
      return caller;
    }
    /** Pack writes (pack, machine and wolf routes): a console token acting as the operator. Worker and browser tokens are 403. */
    function packWriter(req: IncomingMessage, identity: AuthIdentity | undefined): Actor {
      if (!identity || identity.kind !== "console") throw new HubError("forbidden", "only a console token can change the pack");
      const actor = writeActor(req);
      if (actor.kind !== "operator") throw new HubError("forbidden", "pack writes need an operator actor");
      return actor;
    }
    /** A pack reply: the body plus `ETag`; a GET with a matching `If-None-Match` is 304. */
    function sendPack(req: IncomingMessage, res: ServerResponse, r: PackReply): void {
      res.setHeader("ETag", `"${r.etag}"`);
      const none = req.headers["if-none-match"];
      if (req.method === "GET" && typeof none === "string" && none.split(",").some((t) => t.trim().replace(/^W\//, "").replace(/^"|"$/g, "") === r.etag)) {
        res.writeHead(304);
        return void res.end();
      }
      return send(res, r.status, r.body);
    }
    /** A label for a log line: bounded, JSON-escaped (no control characters or line breaks reach the log). */
    const auditLabel = (l: string) => JSON.stringify(l.slice(0, 40));
    /** Mints and revokes: at most DEVICE_MUTATIONS_PER_MIN a minute per calling token (409 busy, retryable). */
    const deviceMutations = new Map<string, number[]>();
    function deviceMutationLimit(tokenId: string, t: number): void {
      const cur = (deviceMutations.get(tokenId) ?? []).filter((x) => t - x < 60_000);
      if (cur.length >= DEVICE_MUTATIONS_PER_MIN) {
        deviceMutations.set(tokenId, cur);
        throw new HubError("busy", "too many device changes; retry in a minute");
      }
      cur.push(t);
      deviceMutations.set(tokenId, cur);
      if (deviceMutations.size > 1000) deviceMutations.delete(deviceMutations.keys().next().value as string);
    }

    async function dispatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
      const url = new URL(req.url ?? "/", "http://hubd");
      res.setHeader(PROTOCOL_VERSION_HEADER, String(PROTOCOL_VERSION));
      if (url.pathname === "/healthz" && req.method === "GET") return send(res, 200, health!.body()); // no auth, no KB/disk (health.ts)
      const m = matchV1Route(req.method ?? "GET", url.pathname);
      // Stall attribution: the route pattern only (never ids, query or auth), ended when the response closes.
      const endActivity = activity.begin(`http:${req.method ?? "GET"} ${typeof m === "object" ? m.route.path : "(other)"}`);
      res.once("close", endActivity);
      // Static console at `/`: only a GET/HEAD no protocol route owns, never under /v1 (scope-policy.ts isStaticPublicPath). No token.
      if (staticHost && m === undefined && isStaticPublicPath(req.method ?? "GET", url.pathname) && staticHost.handle(req, res, url.pathname)) return;
      const isPublic = typeof m === "object" && m.route.public === true;
      let tokenId: string | undefined;
      let identity: AuthIdentity | undefined;
      if (!isPublic) {
        const id = authenticate(req); // 401 before 404/405/body reads
        if (!id && LEGACY_REFUSED.has(req)) throw new HubError("unauthenticated", LEGACY_TOKEN_MESSAGE, { reason: "repair_required" });
        if (!id) throw new HubError("unauthenticated", "missing or invalid bearer token");
        tokenId = id.tokenId;
        identity = id;
        const holder = writerActor.getStore();
        if (holder) holder.actor = { kind: id.scope.kind, id: id.scope.kind === "wolf" ? id.scope.wolf : id.scope.kind === "machine" ? id.scope.machine : (id.tokenId ?? id.owner) };
        let wolfId: string | undefined;
        if (id.kind === "worker") {
          // The wolf the TOKEN resolves to (X-Wolf is only a hint, validated against the host's active wolves); never the raw header.
          try {
            const named = req.headers["x-wolf"];
            const a = assertedActor(req);
            if (a) wolfId = wolfActorFor(a, (Array.isArray(named) ? named[0] : named)?.trim() || undefined).id;
          } catch {
            wolfId = undefined; // unresolved: no wolf attribution
          }
        }
        derive.setWorker(id.kind === "worker", wolfId);
      }
      if (m === undefined) throw new HubError("not_found", `no route ${url.pathname}`);
      if (m === "method") throw new HubError("invalid_request", `method ${req.method} not allowed`);
      const hdr = (n: string) => { const x = req.headers[n.toLowerCase()]; return typeof x === "string" ? x.trim() : undefined; };
      // The client header is only judged when a floor is set: without one a malformed header must not start failing on switch day.
      const gate = checkVersionGate({ protocolVersion: hdr(PROTOCOL_VERSION_HEADER), ...(opts.minClientVersion ? { client: hdr(CLIENT_HEADER), minClientVersion: opts.minClientVersion } : {}) });
      if (!gate.ok) throw new HubError(gate.code, gate.message, gate.details);
      if (identity) requireRouteScope(identity, m.name); // the one scope check (default deny); handlers keep their own finer checks
      readActor(req); // validated for every request; write routes call writeActor() and record the token identity on the ledger event
      const { params } = m;
      switch (m.name) {
        case "hubPairPage": {
          const html = pairPageHtml(consoleUrl);
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Length": Buffer.byteLength(html),
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            "X-Frame-Options": "DENY",
          });
          return void res.end(html);
        }
        case "hubInstall": {
          res.writeHead(200, { "Content-Type": "text/x-shellscript; charset=utf-8", "Content-Length": Buffer.byteLength(INSTALL_SCRIPT), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
          return void res.end(INSTALL_SCRIPT);
        }
        case "hubPair": {
          const addr = req.socket.remoteAddress ?? "?"; // the socket peer; X-Forwarded-For is deliberately NOT trusted
          const t = (opts.now ?? Date.now)();
          // NOTE: the failure bucket is keyed on the socket peer. Behind a local reverse proxy (tailscale serve) every request is 127.0.0.1, so the bucket is GLOBAL (see RUNBOOK 5b).
          if (pairFailureCount(addr, t) >= PAIR_FAILS_PER_MIN) {
            console.log(`hubd: pairing redeem rate-limited remote=${addr}`);
            res.setHeader("Retry-After", "60");
            return send(res, 429, v1Error("rate_limited", "too many failed pairing attempts; retry in a minute").body);
          }
          const body = parseBody(PairRequestSchema, await readBody(req));
          try {
            const out = tokens.redeem(body.code, body.label, body.kind, body.hostId);
            console.log(`hubd: paired token ${out.tokenId} kind=${out.kind} label=${JSON.stringify(out.label)}${out.hostId ? ` hostId=${out.hostId}` : ""}`);
            return send(res, 200, { token: out.token, tokenId: out.tokenId, ...(out.hostId ? { hostId: out.hostId } : {}), ...(out.signedToken ? { signedToken: out.signedToken, publicKey: tokens.publicKey() } : {}) });
          } catch (e) {
            if (e instanceof HubError && e.code === "unauthenticated") recordPairFailure(addr, t);
            if (e instanceof HubError) console.log(`hubd: pairing redeem refused reason=${e.message} kind=${body.kind ?? "console"} remote=${addr}`); // never the code
            throw e;
          }
        }
        case "hubListDevices": {
          const caller = deviceCaller(identity);
          const all = tokens.list();
          const labelOf = new Map(all.map((t) => [t.id, t.label]));
          const devices = all.filter((t) => t.kind !== "worker" || t.scope).map((t) => ({ id: t.id, label: t.label, kind: t.kind, scope: scopeOfRecord(t), createdAt: t.createdAt, lastUsedAt: t.lastUsedAt, self: t.id === caller.tokenId, addedBy: (t.mintedBy && labelOf.get(t.mintedBy)) || null, addedById: t.mintedBy ?? null, isOwner: !!t.isOwner }));
          return send(res, 200, { items: devices, next: null });
        }
        case "hubRevokeDevice": {
          const caller = deviceCaller(identity);
          deviceMutationLimit(caller.tokenId, (opts.now ?? Date.now)());
          const cascade = url.searchParams.get("cascade") === "1";
          const all = tokens.list();
          const target = all.find((t) => t.id === params.id && (t.kind !== "worker" || t.scope)); // a scoped wolf/machine token can be revoked here; a legacy host token cannot
          if (!target) throw new HubError("not_found", "no such device");
          if (!callerIsOwner(all, caller.tokenId)) {
            // not an owner: only itself and the devices descended from it through mintedBy
            const mine = new Set([caller.tokenId]);
            for (let grew = true; grew; ) {
              grew = false;
              for (const t of all) if (t.mintedBy && mine.has(t.mintedBy) && !mine.has(t.id)) (mine.add(t.id), (grew = true));
            }
            if (!mine.has(target.id)) throw new HubError("forbidden", "you can revoke only this device and the devices it added; only an owner device can revoke it");
            // what the revoke would remove (the target, plus its descendants on a cascade) must hold no owner
            const doomed = new Set([target.id]);
            if (cascade) for (let grew = true; grew; ) {
              grew = false;
              for (const t of all) if (t.mintedBy && doomed.has(t.mintedBy) && !doomed.has(t.id) && t.kind !== "worker") (doomed.add(t.id), (grew = true));
            }
            if (all.some((t) => doomed.has(t.id) && t.isOwner)) throw new HubError("forbidden", "only an owner device can revoke an owner device");
          }
          const gone = tokens.revokeDevice(target.id, cascade); // 409 conflict when it would remove the last console token
          const ids = gone.map((t) => t.id);
          console.log(`hubd: token ${caller.tokenId} revoked ${ids.length} device(s) ${ids.join(",")} label=${auditLabel(target.label)}${cascade ? " (cascade)" : ""}${ids.includes(caller.tokenId) ? " (incl. itself)" : ""}`);
          return send(res, 200, { revoked: target.id, self: ids.includes(caller.tokenId), cascaded: ids.filter((i) => i !== target.id) });
        }
        case "hubMintPairingCode": {
          // CSRF: a cross-site page cannot call this. It needs `Authorization: Bearer` (never a cookie, see authenticate) and the body must be JSON
          // (readBody), so a plain cross-origin form/fetch cannot attach the credential; the console also requires its own bearer on /api/devices/pairing-code.
          const device = deviceCaller(identity); // auth before the body is read or parsed
          const body = parseBody(MintPairingCodeRequestSchema, await readBody(req));
          // A machine code (scope machine:<id>) gives a machine its token: owner only. The store checks the machine is in the pack (400 otherwise).
          const caller = body.scope ? ownerCaller(identity) : device;
          deviceMutationLimit(caller.tokenId, (opts.now ?? Date.now)());
          if (body.scope) {
            const m = tokens.mintPairingCode({ scope: body.scope, mintedBy: caller.tokenId, ...(body.label ? { label: body.label } : {}) });
            console.log(`hubd: token ${caller.tokenId} minted a machine pairing code scope=${body.scope} expires ${m.expiresAt}`);
            return send(res, 200, m);
          }
          const out = tokens.mintPairingCode({ kind: "browser", mintedBy: caller.tokenId, ...(body.label ? { label: body.label } : {}) });
          console.log(`hubd: token ${caller.tokenId} minted a browser pairing code label=${auditLabel(body.label ?? "")} expires ${out.expiresAt}`);
          return send(res, 200, out);
        }
        case "hubIssueToken": {
          const caller = ownerCaller(identity);
          const body = parseBody(IssueTokenRequestSchema, await readBody(req));
          const out = tokens.issue(body.scope, body.label ?? body.scope, caller.tokenId);
          console.log(`hubd: token ${caller.tokenId} issued ${out.tokenId} scope=${out.scope} label=${auditLabel(body.label ?? body.scope)}`);
          return send(res, 200, out);
        }
        case "hubGateToken": {
          ownerCaller(identity);
          return send(res, 200, tokens.issueGate(params.id!));
        }
        case "hubGetPack": {
          return sendPack(req, res, await packRoutes.get());
        }
        case "hubPutPack":
        case "hubPatchPack": {
          packWriter(req, identity);
          const body = (await readBody(req)) as Record<string, unknown> | null;
          const ifMatch = ifMatchOf(req.headers["if-match"]);
          if (m.name === "hubPutPack") return sendPack(req, res, await packRoutes.put(body?.pack, ifMatch));
          return sendPack(req, res, await packRoutes.patch(body?.patch, ifMatch));
        }
        case "hubListMachines": {
          return sendPack(req, res, await packRoutes.listMachines());
        }
        case "hubGetMachine": {
          return sendPack(req, res, await packRoutes.getMachine(params.id!));
        }
        case "hubCreateMachine": {
          packWriter(req, identity);
          const machineBody = await readBody(req);
          checkV1Body("POST", "/v1/machines", machineBody);
          return sendPack(req, res, await packRoutes.createMachine(machineBody, ifMatchOf(req.headers["if-match"])));
        }
        case "hubDeleteMachine": {
          packWriter(req, identity);
          const deleted = await packRoutes.deleteMachine(params.id!, ifMatchOf(req.headers["if-match"]));
          // A deleted machine stays deleted: its legacy (scope-less) host tokens are not covered by the scope sweep in registry.onChange and
          // would otherwise hello it back into the pack. Scope-less tokens of a machine never created stay accepted; only a delete revokes them.
          const gone = tokens.revokeWhere((t) => t.kind === "worker" && t.hostId === params.id);
          for (const tid of gone) fireRevoked(tid);
          return sendPack(req, res, deleted);
        }
        case "hubPatchMachine": {
          packWriter(req, identity);
          return sendPack(req, res, await packRoutes.patchMachine(params.id!, await readBody(req), ifMatchOf(req.headers["if-match"])));
        }
        case "hubGetWolf": {
          return sendPack(req, res, await packRoutes.getWolf(params.name!));
        }
        case "hubCreateWolf": {
          packWriter(req, identity);
          return sendPack(req, res, await packRoutes.createWolf(await readBody(req), ifMatchOf(req.headers["if-match"])));
        }
        case "hubPatchWolf": {
          packWriter(req, identity);
          const patch = await readBody(req);
          // The body is judged before the If-Match precondition (docs/architecture/contract.md). The v1 body is a merge patch (null removes a key), so only its keys are checked here: an unknown one is 400.
          if (patch && typeof patch === "object" && !Array.isArray(patch)) {
            noLocal(patch as Record<string, unknown>); // keeps the older, clearer refusal for a machine-local field
            const unknown = Object.keys(patch).filter((k) => !Object.hasOwn(PackWolfSchema.shape, k) && k !== "name");
            if (unknown.length) throw new HubError("invalid_request", `unknown wolf field: ${unknown.map((k) => JSON.stringify(k.slice(0, 40))).join(", ")}`);
          }
          return sendPack(req, res, await packRoutes.patchWolf(params.name!, patch, ifMatchOf(req.headers["if-match"])));
        }
        case "hubDeleteWolf": {
          packWriter(req, identity);
          return sendPack(req, res, await packRoutes.deleteWolf(params.name!, ifMatchOf(req.headers["if-match"])));
        }
        case "hubRetireWolf": {
          const by = packWriter(req, identity).id;
          // An empty body (no Content-Length, 0, or an empty chunked body) reads as {}: readBody does that for any empty text.
          const retireBody = await readBody(req);
          checkV1Body("POST", "/v1/wolves/:name/retire", retireBody);
          return sendPack(req, res, await packRoutes.retireWolf(params.name!, retireBody, ifMatchOf(req.headers["if-match"]), by));
        }
        case "listWolves": {
          // The pack's wolf list from the registry: online when the owning host's link is online (asleep/offline hosts show offline; the relay names the state).
          // A worker token sees only its own host's wolves (it must not enumerate other hosts).
          const wolves = (registry.wolvesView() as { name: string; host?: string; status?: string }[]).filter((w) => w.status !== "retired" && (!identity || identity.kind !== "worker" || w.host === identity.hostId)).map((w) => {
            const online = liveState.wolfState(w.host, w.name) === "online";
            const f: { librarian: boolean; kbReadable: boolean; color?: string } = online ? registry.kbFlags(w.name) : { librarian: false, kbReadable: false }; // flags only from a live link: an offline host claims nothing
            return { id: w.name, name: w.name, host: w.host ?? "", status: online ? "online" : "offline", librarian: f.librarian, kbReadable: f.kbReadable, ...(f.color && (THREAD_COLOR_KEYS as readonly string[]).includes(f.color) ? { color: f.color } : {}) }; // an unknown key is dropped: the client schema is an enum and one bad value would fail the whole roster
          });
          // v1 `items`: the same wolves as pack-backed rows (pack fields + state) carrying the legacy fields. `wolves` stays for the console and harness until F17.
          const pack = await registry.readPack();
          const items = wolves.map((w) => {
            const { status: _s, ...pw } = (pack?.wolves[w.name] ?? {}) as Record<string, unknown>;
            // The registry host wins over the pack machine until F17, when `wolves`/`host` go.
            return { ...pw, ...w, ...(w.host ? { machine: w.host } : {}), state: w.status };
          });
          return send(res, 200, { items, next: null, wolves });
        }
        case "hubListWork": {
          const q = url.searchParams;
          for (const k of q.keys()) if (!WORK_LIST_PARAMS.has(k)) throw new HubError("invalid_request", `unknown filter ${JSON.stringify(k.slice(0, 40))}; GET /v1/work takes ${[...WORK_LIST_PARAMS].join(", ")}`);
          if (q.has("domain") && q.has("workspace") && q.get("domain") !== q.get("workspace")) throw new HubError("invalid_request", "domain and workspace name the same filter and differ; send one");
          const domain = q.get("domain") ?? q.get("workspace"); // v1 names it `workspace`
          const wanted = (q.get("ids") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
          if (wanted.length > WORK_LIST_MAX_IDS) throw new HubError("invalid_request", `ids: at most ${WORK_LIST_MAX_IDS} ids per request`);
          const partOf = q.get("partOf") ?? undefined;
          if (!domain && wanted.length === 0 && !partOf) throw new HubError("invalid_request", "domain is required");
          if (domain && !DOMAIN_RE.test(domain)) throw new HubError("invalid_request", "domain must be lower-case letters, digits and hyphens");
          const flag = q.get("graduated");
          if (flag !== null && flag !== "true" && flag !== "false") throw new HubError("invalid_request", "graduated must be true or false");
          const archived = q.get("archived");
          if (archived !== null && archived !== "0" && archived !== "1") throw new HubError("invalid_request", "archived must be 0 or 1");
          if (q.get("fields") !== null && q.get("fields") !== "summary") throw new HubError("invalid_request", "fields must be summary");
          if (domain) requireKbDomain(identity, domain);
          // Without a domain (ids or partOf only) the answer spans the domains this caller may read.
          const domains = domain ? [domain] : readableKbDomains(identity);
          const limitRaw = q.get("limit");
          if (limitRaw !== null && (!/^\d+$/.test(limitRaw) || Number(limitRaw) < 1 || Number(limitRaw) > 500)) throw new HubError("invalid_request", "limit must be 1 to 500");
          const cursor = q.get("cursor");
          const answer = queryWorkItems(roots, domains, { ...(wanted.length ? { ids: wanted } : {}), ...(q.get("stage") ? { stage: q.get("stage")! } : {}), ...(q.get("assignee") ? { assignee: q.get("assignee")! } : {}), ...(partOf ? { partOf } : {}), ...(q.get("kind") ? { kind: q.get("kind")! } : {}), ...(q.get("area") ? { area: q.get("area")! } : {}), includeArchived: flag === "true" || archived === "1" });
          if (limitRaw === null && cursor === null) return send(res, 200, { ...answer, next: null });
          // Paging: items in id order, the cursor is the last id of the previous page; `next` is null on the last page.
          const sorted = [...answer.items].sort((a, b) => ((a.id as string) < (b.id as string) ? -1 : 1));
          const rest = cursor === null ? sorted : sorted.filter((i) => (i.id as string) > cursor);
          const size = limitRaw === null ? 100 : Number(limitRaw);
          const page = rest.slice(0, size);
          return send(res, 200, { items: page, next: rest.length > size ? (page[page.length - 1]!.id as string) : null });
        }
        case "hubGetWorkRecord": {
          if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
          const rec = readWorkRecordFor(roots, params.id);
          if (!rec) throw new HubError("not_found", `work item ${params.id}`);
          return send(res, 200, rec);
        }
        case "hubKbSettings": {
          deviceCaller(identity);
          return send(res, 200, kbSettings.view());
        }
        case "hubKbSettingsPatch": {
          ownerCaller(identity);
          const body = parseBody(KbSettingsPatchSchema, await readBody(req));
          return send(res, 200, await kbSettings.patch(body));
        }
        case "hubKbRetire":
        case "hubKbMove":
        case "hubKbDelete":
        case "hubKbRestore": {
          ownerCaller(identity); // owner devices only; checked before the body is read
          const actor = writeActor(req);
          const raw = await readJson(req, { maxBytes: 64 * 1024, timeoutMs: opts.bodyTimeoutMs ?? 10_000 });
          const mg = kbManage!;
          if (m.name === "hubKbRetire") return send(res, 200, await mg.retire(actor, parseBody(KbRetireRequestSchema, raw)));
          if (m.name === "hubKbMove") return send(res, 200, await mg.move(actor, parseBody(KbMoveRequestSchema, raw)));
          if (m.name === "hubKbDelete") return send(res, 200, await mg.delete(actor, parseBody(KbDeleteRequestSchema, raw)));
          return send(res, 200, await mg.restore(actor, parseBody(KbRestoreRequestSchema, raw)));
        }
        case "hubKbHistory": {
          if (identity?.kind !== "worker") ownerCaller(identity); // history: an owner device, or a wolf token (the dispatch scope check admits wolf only)
          return send(res, 200, kbManage!.history(params.id));
        }
        case "hubKbCurationPlan": {
          deviceCaller(identity);
          return send(res, 200, await kbSettings.plan(inboxRoot, { curatorOn: curator?.status().enabled === true }));
        }
        case "submitContribution": {
          const tokenActor = writeActor(req);
          requireKnowledge("contribution");
          try {
            const submitted = await readJsonObject(req, res);
            const named = typeof submitted.json.from === "string" ? submitted.json.from : undefined;
            const stored = storeContribution(opts.dataDir, wolfActorFor(tokenActor, named), submitted, inboxRoot, (() => {
              const a = wolfActorFor(tokenActor, named);
              return a.kind === "wolf" ? domainsOf(a.id) : undefined; // an operator may submit for any lane
            })(), roleRefusal);
            return send(res, stored.duplicate ? 200 : 201, stored);
          } catch (e) {
            if (e instanceof ContributionError) throw new HubError(e.code, e.message, e.details);
            throw e;
          }
        }
        case "hubContributionReceipts": {
          const wolf = receiptWolf(req, url);
          const q = parseBody(ContributionReceiptsQuerySchema, Object.fromEntries(url.searchParams));
          const page = await receiptsPage(roots, opts.dataDir, wolf, { ...(q.limit !== undefined ? { limit: q.limit } : {}), ...(q.cursor !== undefined ? { cursor: q.cursor } : {}) }, inboxRoot);
          // `curated` (a synchronous scan of the whole handled directory) is for old readers and rides the first page only.
          return send(res, 200, { ...(q.cursor === undefined ? { curated: curatedTopics(opts.dataDir, wolf, inboxRoot) } : {}), ...page });
        }
        case "hubContributions": {
          const wolf = receiptWolf(req, url);
          const q = parseBody(V1_BY_KEY.get("GET /v1/contributions")!.query as never, Object.fromEntries(url.searchParams)) as { limit: number; cursor?: string; workspace?: string };
          // A `workspace` filter applies after paging, so a page can come back short. Scan at most limit*4 receipts per call (the scan is synchronous disk work): a short page with a `next` cursor means "ask again".
          const items: { id: string; workspace?: string }[] = [];
          let scanned = 0;
          let cursor = q.cursor;
          let next: string | null = null;
          const budget = q.limit * 4;
          while (items.length < q.limit && scanned < budget) {
            const page = await receiptsPage(roots, opts.dataDir, wolf, { limit: Math.min(q.limit, budget - scanned), ...(cursor !== undefined ? { cursor } : {}) }, inboxRoot);
            scanned += page.receipts.length;
            for (const r of page.receipts) if (!q.workspace || r.workspace === q.workspace) items.push({ id: r.id, ...(r.workspace !== undefined ? { workspace: r.workspace } : {}) });
            next = page.next ?? null;
            if (next === null) break;
            cursor = next;
          }
          if (items.length > q.limit) { items.length = q.limit; next = items[q.limit - 1]!.id; } // a receipt id is its own paging cursor
          return send(res, 200, { items, next });
        }
        case "hubContributionCheck": {
          const wolf = receiptWolf(req, url);
          const body = parseBody(ContributionCheckBodySchema, await readJson(req, { maxBytes: WORK_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          return send(res, 200, { unchanged: unchangedItems(opts.dataDir, wolf, body.items, inboxRoot) });
        }
        case "hubKbMatch": {
          const raw = await readJson(req, { maxBytes: KB_COMMIT_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 });
          if (!identity) throw new HubError("unauthenticated", "missing or invalid bearer token"); // dispatch already guarantees this; never fall through to "every domain"
          if (raw && typeof raw === "object" && "text" in raw) {
            // The v1 body: one text, the best matches as {id, score}. The {candidates} batch below is the release review's older shape.
            checkV1Body("POST", "/v1/kb/match", raw);
            const v = raw as { text: string; domain?: string };
            if (v.domain) requireKbDomain(identity, v.domain);
            const out = await matchKb(roots, [{ title: v.text.slice(0, 80), body: v.text, ...(v.domain ? { domain: v.domain } : {}) }], opts.ollama ?? ollamaFromEnv(), readableDomains(identity), kbMatchCache);
            return send(res, 200, { matches: (out.results[0]?.matches ?? []).map((m) => ({ id: m.id, score: m.score })) });
          }
          const body = parseBody(KbMatchBodySchema, raw);
          for (const c of body.candidates) if (c.domain) requireKbDomain(identity, c.domain);
          return send(res, 200, await matchKb(roots, body.candidates, opts.ollama ?? ollamaFromEnv(), readableDomains(identity), kbMatchCache));
        }
        case "hubKbSearch": {
          const body = parseBody(KbSearchBodySchema, await readJson(req, { maxBytes: KB_COMMIT_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          if (!identity) throw new HubError("unauthenticated", "missing or invalid bearer token");
          if (body.workspace) requireKbDomain(identity, body.workspace);
          return send(res, 200, await searchKb(roots, body, opts.ollama ?? ollamaFromEnv(), readableDomains(identity), kbMatchCache));
        }
        case "hubCreateWork": {
          const actor = writeActor(req);
          const rawBody = await readBody(req);
          // An array creates several items in one request (1 to 50, all or nothing at the gate; the answer is `{items: [{id, item}]}`).
          if (Array.isArray(rawBody) && rawBody.length > 50) throw new HubError("invalid_request", "at most 50 items per request");
          const bodies = Array.isArray(rawBody) ? (checkV1Body("POST", "/v1/work", rawBody), rawBody.map((b) => parseBody(CreateWorkRequestSchema, b))) : [parseBody(CreateWorkRequestSchema, rawBody)];
          const gateCreate = (body: (typeof bodies)[number]) => {
            if (identity?.kind === "worker") {
              // Same as the proxy: the write-items role on the workspace; the new item is the wolf's own (or under a feature, that feature's wolf).
              const named = req.headers["x-wolf"];
              const wolf = wolfActorFor(actor, typeof named === "string" ? named : undefined).id;
              gateRole(registry.rolesOf(wolf), wolf, body.domain, "write-items");
              if (body.assignee !== wolf) {
                const parent = body.partOf ? loadWorkState(roots).get(body.partOf as never) : undefined;
                if (!parent || String(parent.assignee ?? "") !== body.assignee) throw new HubError("forbidden", "a wolf can only create a loose item for itself; only the owner can assign one to another wolf");
              }
            }
          };
          const out = await keyedWrite(req, url.pathname, actor, 201, rawBody, () => {
            for (const b of bodies) gateCreate(b);
            // All or nothing: when a later item fails to create, the ones already made are deleted again and the failure answers the request.
            const made: ReturnType<typeof createItem>[] = [];
            try {
              for (const b of bodies) made.push(createItem(roots, b));
            } catch (e) {
              for (const m of made.reverse()) { try { deleteItem(roots, m.id); } catch { /* best effort: the original failure is the answer */ } }
              throw e;
            }
            return Array.isArray(rawBody) ? { items: made } : made[0]!;
          });
          return sendWork(res, out.status, out.body);
        }
        case "hubGetWork": {
          if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
          const item = cachedWorkState(roots).get(params.id as never);
          const etag = item ? workEtag(roots, params.id) : undefined;
          if (!item || !etag) throw new HubError("not_found", `work item ${params.id}`);
          const readable = readableDomains(identity!);
          if (readable && !readable.has(String(item.domain))) throw new HubError("not_found", `work item ${params.id}`); // a worker host's foreign domain looks absent
          const inm = req.headers["if-none-match"];
          if (ifNoneMatchHits(typeof inm === "string" ? inm : undefined, `"${etag}"`)) {
            res.writeHead(304, { ETag: `"${etag}"` });
            return void res.end();
          }
          return sendWork(res, 200, { item, etag, body: resolveWorkItem(roots, String(item.domain), String(item.id))?.body ?? null });
        }
        case "hubPatchWorkBatch": {
          let actor = writeActor(req);
          const raw = await readBody(req);
          const body = parseBody(BatchPatchRequestSchema, raw);
          const entries = body.ops.map(({ id, if_match, ...fields }) => {
            if (!WORK_ID.test(id)) throw new HubError("invalid_request", "malformed work item id");
            return { id, ifMatch: if_match, ops: normalisePatch(fields as never) };
          });
          if (entries.some((e) => e.ops.some(isOwnerOnlyOp))) actor = writeActor(req, { ownerOnly: true });
          const out = await keyedWrite(req, url.pathname, actor, 200, raw, (ctx) => {
            gateWorkerWrites(req, actor, entries); // every item first: one forbidden item refuses the whole batch
            // Validate every op's target and If-Match first (nothing is applied until all hold). On a replay the first stale op files ONE conflict card
            // (that op alone as a single PATCH of its item) and the whole batch applies nothing; live, it is a plain 409 naming the op (F18: 412).
            const filing = filingFor(req, actor, identity?.kind === "worker");
            for (const [index, e] of entries.entries()) {
              if (!loadWorkState(roots).get(e.id as never)) throw new HubError("not_found", `work item ${e.id} not found (op ${index})`, { index: String(index), id: e.id });
              const { id: _id, if_match: _im, ...fields } = body.ops[index]!;
              if (fileStaleWrite(filing, ctx, e.id, { method: "PATCH", path: `/v1/work/${e.id}`, body: fields, outboxType: "work" }, mismatchAnswer, e.ifMatch, index)) return null;
            }
            applyBatch(roots, entries.map((e) => ({ id: e.id, ops: e.ops })));
            return { results: entries.map((e) => ({ id: e.id, etag: workEtag(roots, e.id)! })) };
          }, () => gateWorkerArchive(actor, entries));
          return sendWork(res, out.status, out.body);
        }
        case "hubRecordWork": {
          const actor = writeActor(req);
          if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
          const raw = await readBody(req);
          const body = parseBody(RecordAppendBodySchema, raw);
          const ops = normalisePatch({ op: "recordAppend", lines: body.lines, group: body.group } as never);
          const ifMatchRaw = ifMatchOf(req.headers["if-match"]);
          const out = await keyedWrite(req, url.pathname, actor, 200, raw, (ctx) => {
            gateWorkerWrites(req, actor, [{ id: params.id, ops }]);
            if (fileStaleWrite(filingFor(req, actor, identity?.kind === "worker"), ctx, params.id, { method: "POST", path: url.pathname, body, outboxType: "record" }, mismatchAnswer, ifMatchRaw)) return null;
            const recordAdded = { count: 0 };
            applyOps(roots, params.id, ops, {}, { recordAdded });
            return { ok: true as const, etag: workEtag(roots, params.id)!, added: recordAdded.count };
          });
          return sendWork(res, out.status, out.body);
        }
        case "hubPatchWork": {
          let actor = writeActor(req);
          if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
          // Pick the arm by shape so a malformed body reports the real issue, not a bare "invalid_union".
          const raw = await readBody(req);
          const isBatch = typeof raw === "object" && raw !== null && "ops" in raw;
          const ops = normalisePatch(isBatch ? parseBody(PatchWorkBatchSchema, raw) : parseBody(SinglePatchWorkOpSchema, raw));
          if (ops.some(isOwnerOnlyOp)) actor = writeActor(req, { ownerOnly: true });
          const ifMatch = ifMatchOf(req.headers["if-match"]);
          const out = await keyedWrite(req, url.pathname, actor, 200, raw, (ctx) => {
            gateWorkerWrites(req, actor, [{ id: params.id, ops }]);
            if (fileStaleWrite(filingFor(req, actor, identity?.kind === "worker"), ctx, params.id, { method: "PATCH", path: url.pathname, body: raw, outboxType: "work" }, mismatchAnswer, ifMatch)) return null;
            // The old proxy's write half: a move under another wolf's feature is a handoff (the task takes that feature's assignee); an unknown assignee is a 400.
            const { item, reassigned } = applyPatchOps(roots, params.id, ops, { knownWolf: knownWolfOrThrow });
            return { item, etag: workEtag(roots, params.id), ...(reassigned ? { reassigned } : {}) };
          }, () => gateWorkerArchive(actor, [{ id: params.id, ops }]));
          return sendWork(res, out.status, out.body);
        }
        case "hubDeleteWork": {
          const actor = writeActor(req);
          if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
          if (identity?.kind === "worker") throw new HubError("forbidden", "a worker token cannot delete work items; only the owner can"); // the proxy has no DELETE either
          const deleted = await writeWork(actor, () => { const ids = deleteItem(roots, params.id); sweepOrphanRequests(); return ids; });
          return send(res, 200, { deleted });
        }
        case "hubHoldWork":
        case "hubUnholdWork": {
          // F7-5: start / release. Assignee-only; a wolf that is not the assignee is refused and an assign request is filed for the owner.
          const release = m.name === "hubUnholdWork";
          const tokenActor = writeActor(req);
          const actor = wolfActorFor(tokenActor, await namedWolf(req, tokenActor));
          if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
          const ifMatch = ifMatchOf(req.headers["if-match"]);
          const worker = identity?.kind === "worker";
          const asWolf = worker || actor.kind === "wolf";
          let filed: ApprovalRequest | undefined;
          let out: { status: number; body: unknown };
          try {
            // Checked inside the queue, so it is ordered against a retire. A wolf with no registry entry is not refused (registry optional until cutover).
            out = await keyedWrite(req, url.pathname, actor, 200, null, (ctx) => {
              if (registry.isRetired(actor.id as never)) throw new HubError("forbidden", `wolf ${actor.id} is retired and cannot start or release work`);
              const target = loadWorkState(roots).get(params.id as never);
              if (target && worker) gateRole(registry.rolesOf(actor.id), actor.id, target.domain, "write-items"); // the PATCH gate's code (forbidden)
              // A start the hub would refuse or that writes nothing (no target stage) files no card: it runs the hold path below and answers its real 4xx or no-op.
              const to = release ? undefined : holdTarget(roots, params.id, shapeOfSync(opts.dataDir, String(target?.domain ?? "")));
              if (release || to !== undefined) {
                const queued = { method: release ? ("DELETE" as const) : ("PUT" as const), path: url.pathname, body: (release ? {} : { stage: to }) as Record<string, unknown>, outboxType: "work" as const };
                if (fileStaleWrite(filingFor(req, actor, worker), ctx, params.id, queued, mismatchAnswer, ifMatch)) return null;
              }
              try {
                const item = holdItem(roots, params.id, actor.id, shapeOfSync(opts.dataDir, String(target?.domain ?? "")), release);
                return { item, etag: workEtag(roots, params.id) };
              } catch (e) {
                if (!(e instanceof HubError) || e.details?.code !== NOT_ASSIGNEE || release || !asWolf) throw e;
                // Not the assignee: ask the owner to assign it to this wolf. One pending request per item: a repeat names the same one.
                let requestId: string | undefined;
                try {
                  filed = approvals.create(params.id, { kind: "reassign", target: actor.id, wolf: actor.id }, { wolf: actor.id });
                  requestId = filed.id;
                } catch (f) {
                  if (!(f instanceof HubError)) throw f;
                  if (f.details?.reason === "request_pending") requestId = f.details?.requestId === undefined ? undefined : String(f.details.requestId);
                }
                throw new HubError("forbidden", e.message, { code: NOT_ASSIGNEE, ...(requestId ? { requestId } : {}) });
              }
            });
          } finally {
            if (filed) { bus.emit({ type: "work-request-changed", requestId: filed.id, itemId: filed.workId, kind: filed.kind, status: "pending" }); bus.requestFiled(filed, itemDomain(filed.workId)); }
          }
          return sendWork(res, out.status, out.body);
        }
        case "hubPostWorkObservations":
        case "hubGetWorkObservations":
        case "hubFlushWorkObservations": {
          if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
          const item = loadWorkState(roots).get(params.id as never) as { assignee?: string } | undefined;
          if (!item) throw new HubError("not_found", `no work item ${params.id}`);
          if (m.name === "hubFlushWorkObservations") {
            ownerCaller(identity);
            return send(res, 200, await flushObservations(params.id));
          }
          if (m.name === "hubGetWorkObservations") return send(res, 200, await workObservations.read(params.id));
          // Post: the assignee wolf (its own token), or the operator. A wolf that is not the assignee is refused.
          const tokenActor = writeActor(req);
          const actor = wolfActorFor(tokenActor, url.searchParams.get("wolf") ?? undefined); // the wolf is named in the query: the body is the observations
          if (identity?.kind === "worker" || actor.kind === "wolf") {
            // Explicit worker gate (the /v1/work PATCH and Record handlers have none): the role on the item's workspace, then the assignee.
            requireRole(actor.id, String((item as { domain?: string }).domain ?? ""), "write-items", "push observations");
            if (item.assignee !== actor.id) throw new HubError("forbidden", `${params.id} is assigned to another wolf`, { code: NOT_ASSIGNEE });
          }
          const body = parseBody(PostWorkObservationsBodySchema, await readBody(req));
          const untagged = body.observations.filter((o) => o.work !== params.id).map((o) => o.id);
          if (untagged.length) throw new HubError("invalid_request", `observations must be tagged with ${params.id}`, { code: "untagged_observation", ids: untagged.slice(0, 20).join(",") });
          return send(res, 200, await workObservations.add(params.id, body.observations, body.pending));
        }
        case "hubKbCommit": {
          const actor = writeActor(req); // `system` cannot be asserted, so over HTTP this is the operator; a wolf is 403 below
          if (actor.kind !== "operator") throw new HubError("forbidden", "only the operator (or the in-process curator) may commit to the KB");
          const body = parseBody(KbCommitRequestSchema, await readJson(req, { maxBytes: KB_COMMIT_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          if (body.changes.some((c) => c.op === "delete")) ownerCaller(identity); // deleting KB entries needs an owner-marked login (hubd tokens owner)
          return send(res, 200, await kbWriter!.commit(actor, body));
        }
        case "hubKbRemoveSection": {
          const actor = writeActor(req);
          if (actor.kind !== "operator") throw new HubError("forbidden", "only the operator may remove a KB section");
          const body = parseBody(KbSectionRemoveRequestSchema, await readJson(req, { maxBytes: 64 * 1024, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          ownerCaller(identity); // removing a section needs an owner-marked login
          return send(res, 200, await kbWriter!.removeSection(actor, body));
        }
        case "hubKbCommitList": {
          const q = parseBody(KbCommitListQuerySchema, Object.fromEntries(url.searchParams));
          if (q.domain !== undefined) requireKbDomain(identity, q.domain); // first: a worker cannot probe which domains exist
          return send(res, 200, listKbCommits(revisions, roots, q.domain !== undefined ? [q.domain] : readableKbDomains(identity), q, (() => { try { ownerCaller(identity); return true; } catch { return false; } })()));
        }
        case "hubKbChanges": {
          requireKbDomain(identity, params.domain);
          const q = url.searchParams;
          const sinceRaw = q.get("since");
          if (sinceRaw !== null && !/^\d{1,15}$/.test(sinceRaw)) throw new HubError("invalid_request", "since must be a non-negative integer");
          if (sinceRaw !== null && Number(sinceRaw) > 0 && q.get("epoch") === null) throw new HubError("invalid_request", "epoch is required when since > 0");
          const mb = q.get("maxBytes");
          if (mb !== null && !/^[1-9]\d{0,12}$/.test(mb)) throw new HubError("invalid_request", "maxBytes must be a positive integer");
          return send(res, 200, revisions.changesSince(params.domain, sinceRaw === null ? 0 : Number(sinceRaw), q.get("epoch") ?? undefined, mb === null ? undefined : Math.min(Number(mb), KB_COMMIT_BODY_LIMIT)));
        }
        case "hubListWorkspaces":
          return send(res, 200, await workspaceRoutes.list());
        case "hubGetWorkspace":
          return send(res, 200, await workspaceRoutes.get(params.id!));
        case "hubCreateWorkspace": {
          ownerCaller(identity);
          return send(res, 201, await workspaceRoutes.create(parseBody(WorkspaceCreateBodySchema, await readBody(req))));
        }
        case "hubPatchWorkspace": {
          ownerCaller(identity);
          return send(res, 200, await workspaceRoutes.update(params.id!, parseBody(WorkspaceUpdateBodySchema, await readBody(req)).settings));
        }
        case "hubDeleteWorkspace": {
          ownerCaller(identity);
          return send(res, 200, await workspaceRoutes.remove(params.id!));
        }
        case "hubPutWorkspaceShape": {
          ownerCaller(identity);
          return send(res, 200, await workspaceRoutes.pushShape(params.id!, await readBody(req)));
        }
        case "hubGetWorkspaceInstructions":
          await workspaceRoutes.get(params.id!); // 404 for an unknown workspace
          return send(res, 200, await listDocs(opts.dataDir, params.id!, url.searchParams.get("text") === "1"));
        case "hubGetWorkspaceDoc": {
          await workspaceRoutes.get(params.id!);
          const doc = await getDoc(opts.dataDir, params.id!, params.name!);
          if (!doc) throw new HubError("not_found", `no document "${params.name}"`);
          return send(res, 200, doc);
        }
        case "hubListWorkspaceDocRevisions": {
          await workspaceRoutes.get(params.id!);
          return send(res, 200, { items: await listDocRevisions(opts.dataDir, params.id!, params.name!) });
        }
        case "hubPutWorkspaceDoc":
        case "hubDeleteWorkspaceDoc": {
          const caller = ownerCaller(identity);
          await workspaceRoutes.get(params.id!);
          const by = writerActor.getStore()?.actor?.id ?? caller.tokenId;
          const doc =
            m.name === "hubPutWorkspaceDoc"
              ? await (async () => {
                  const b = parseBody(WorkspaceDocPutBodySchema, await readBody(req));
                  return putDoc(opts.dataDir, params.id!, params.name!, b.text, b.basedOnRevision, by);
                })()
              : await deleteDoc(opts.dataDir, params.id!, params.name!, parseBody(WorkspaceDocDeleteQuerySchema, Object.fromEntries(url.searchParams)).basedOnRevision, by);
          bus.emitV1("workspace.instructions-changed", { workspace: params.id!, name: doc.name, revision: doc.revision, deleted: doc.deleted }, writerActor.getStore()?.actor ?? { kind: "system", id: "hub" }, params.id!);
          return send(res, 200, { revision: doc.revision });
        }
        case "hubPresence": {
          // Scope is checked once in dispatch (scope-policy ROUTE_SCOPES): presence is pack-wide for every paired scope.
          const snap = presenceStore.snapshot(health!.self());
          // A worker token may not learn which work item a thread is bound to unless the item's workspace is one its host subscribes to (the id names its domain).
          const readable = identity ? readableDomains(identity) : undefined;
          if (!readable) return send(res, 200, snap);
          const visible = (task: string): boolean => [...readable].some((d) => task.startsWith(`work-${d}-`));
          return send(res, 200, { ...snap, wolves: snap.wolves.map((w) => ({ ...w, threads: w.threads.map(({ task, ...t }) => (task && visible(task) ? { ...t, task } : t)) })) });
        }
        case "registryListInstances": {
          // Rows carry absolute checkout paths. A non-public route always has an identity (no token is 401 before this point), so `identity`
          // is never undefined here; if that ever changed, the answer must be empty, never everything. Owner, device and console tokens see all;
          // a wolf or machine token only the rows whose KB `domain` it may read (the workspace name is chosen by the host, so it proves nothing).
          const readable = identity ? readableDomains(identity) : new Set<string>();
          const now = Date.now();
          return send(res, 200, {
            instances: registry
              .instances()
              .filter((i) => !readable || (i.domain !== undefined && readable.has(i.domain)))
              .map((i) => {
                const presence = link.presence(i.host);
                return { ...i, presence, ...(presence !== "online" && now - Date.parse(i.seenAt) > INSTANCE_STALE_MS ? { stale: true } : {}) };
              }),
          });
        }
        case "hubModels": {
          const q = parseBody(ModelCatalogQuerySchema, Object.fromEntries(url.searchParams));
          const machines = presenceStore.snapshot(health!.self()).machines;
          const sc = identity?.scope;
          if ((q.wolf || q.machine) && identity && (sc!.kind === "wolf" || sc!.kind === "machine")) {
            // Machine-scoped answers reveal key presence and transport: a wolf or machine may ask only about its own host. Owner and device tokens (the console's path) are owner-equivalent.
            const placed = (n: string) => (registry.list("wolves") as { name: string; host?: string }[]).some((w) => w.name === n && w.host === identity.hostId);
            if (!modelQueryAllowed(q, machines, { hostId: identity.hostId, wolf: sc!.kind === "wolf" ? sc!.wolf : undefined, placed })) throw new HubError("forbidden", "machine-scoped model reachability is for the owner, or a wolf or machine asking about itself");
          }
          return send(res, 200, modelCatalog(q, machines));
        }
        case "hubNeedsYou": {
          // The owner (an owner or device token) sees everything; a wolf or machine token only its own wolves' cards and the workspaces it can read.
          const q = parseBody(NeedsYouQuerySchema, Object.fromEntries(url.searchParams));
          const kind = identity?.scope.kind;
          const all = !identity || kind === "owner" || kind === "device";
          const readable = identity ? readableDomains(identity) : undefined;
          const caller = all ? { all: true } : { all: false, wolf: (n: string) => (identity!.scope.kind === "wolf" ? identity!.scope.wolf === n : (registry.list("wolves") as { name: string; host?: string }[]).some((w) => w.name === n && w.host === identity!.hostId)), domain: (d: string) => readable?.has(d) === true };
          return send(res, 200, await needsYou.read(caller, q));
        }
        case "hubPackHealth": {
          // Cheap and async-free: grades the in-memory presence snapshot; no probe, no disk (hubd runs on one CPU under a watchdog).
          return send(res, 200, gradePackHealth(presenceStore.snapshot(health!.self()), opts.now ? opts.now() : Date.now()));
        }
        case "hubUpdates": {
          // Async and cached: the manifest fetch has a timeout and a TTL, and the presence snapshot is in memory. A failed fetch only sets manifestError.
          const presence = presenceStore.snapshot(health!.self());
          const channels = new Set<"stable" | "main">(["stable"]);
          if (presence.hub.entry.channel === "main") channels.add("main");
          for (const m of presence.machines) if (m.entries.some((e) => e.kind === "workerd" && e.channel === "main")) channels.add("main");
          const manifests: Partial<Record<"stable" | "main", Awaited<ReturnType<typeof updateManifests.stable>>>> = {};
          await Promise.all([...channels].map(async (c) => { manifests[c] = await updateManifests[c](); }));
          return send(res, 200, buildUpdatesView({ presence, manifests, commands: (h) => link.commands(h) }));
        }
        case "hubUpdateNotes": {
          const q = parseBody(UpdateNotesQuerySchema, Object.fromEntries(url.searchParams));
          const tag = `${q.component}/v${q.version}`;
          const plain = `https://github.com/${RELEASE_REPO}/releases/tag/${tag}`;
          // Only versions the hub knows (running or newest in a manifest) reach GitHub; anything else is answered without a call.
          const presence = presenceStore.snapshot(health!.self());
          const known = new Set<string>();
          if (q.component === "hubd" && presence.hub.entry.version) known.add(presence.hub.entry.version);
          for (const m of presence.machines) if (q.component === "workerd") { const v = m.versions.workerd; if (v) known.add(v); }
          for (const fetcher of Object.values(updateManifests)) { const e = (await fetcher()).manifest?.components[q.component]; if (e) known.add(e.version); }
          const notes = known.has(q.version) ? await releaseNotes.get(tag) : null;
          return send(res, 200, notes ? { component: q.component, version: q.version, status: "ok", body: notes.body, url: notes.url } : { component: q.component, version: q.version, status: "unavailable", url: plain });
        }
        case "hubGetPref": {
          const who = deviceCaller(identity);
          return send(res, 200, { value: await prefs.get(who.owner, params.key ?? "") });
        }
        case "hubPutPref": {
          const who = deviceCaller(identity);
          const body = await readBody(req);
          if (body === null || typeof body !== "object" || !("value" in body)) throw new HubError("invalid_request", "body must be {value}");
          const value = (body as { value: unknown }).value;
          await prefs.put(who.owner, params.key ?? "", value);
          return send(res, 200, { value });
        }
        case "hubGetGraphPositions": {
          deviceCaller(identity);
          return send(res, 200, { positions: await graphPositions.get() });
        }
        case "hubPutGraphPositions": {
          deviceCaller(identity);
          const body = parseBody(GraphPositionsBodySchema, await readBody(req));
          return send(res, 200, { stored: await graphPositions.merge(body.positions) });
        }
        case "hubSttToken": {
          deviceCaller(identity);
          return send(res, 200, await stt.mint());
        }
        case "hubMachineKeys": {
          deviceCaller(identity);
          return send(res, 200, { keys: machineKeys.all() });
        }
        case "hubMachineKeysOf": {
          deviceCaller(identity);
          const k = machineKeys.get(params.id!);
          if (!k) throw new HubError("not_found", `no key for machine ${params.id!.slice(0, 64)}`);
          // The hub only knows the machine's hello public key, so the one named slot is the fixed "pubkey" (the key to seal to); real key slots (anthropic, deepgram, ...) are the machine's own and come through key.* commands.
          return send(res, 200, { keys: [{ name: "pubkey", set: true }], machineKey: { publicKey: k.pubkey, fingerprint: k.fingerprint, changed: k.changed } });
        }
        case "hubKbDomains": {
          deviceCaller(identity);
          const readable = readableDomains(identity!); // a worker sees only its host's domains; undefined = every domain
          return send(res, 200, { items: (registry.list("domains") as { name: string }[]).filter((d) => !readable || readable.has(d.name)).map((d) => ({ id: d.name, name: d.name })), next: null });
        }
        case "hubKbDomain": {
          deviceCaller(identity);
          const readable = readableDomains(identity!);
          if (readable && !readable.has(params.domain!)) throw new HubError("not_found", "no such domain"); // same answer as an unknown one
          const d = registry.get("domains", params.domain!) as { name: string };
          return send(res, 200, { id: d.name, name: d.name });
        }
        case "hubKbUsage": {
          deviceCaller(identity);
          if (!kbUsageRef) return send(res, 409, v1Error("kb_unavailable", "kb usage counters are not running").body);
          const readable = readableDomains(identity!);
          if ((readable && !readable.has(params.domain!)) || !listDomainDirs(roots.kbBase).includes(params.domain!)) throw new HubError("not_found", "no such domain");
          return send(res, 200, await kbUsageReport(roots, kbUsageRef, params.domain!));
        }
        case "hubMachineKeyAck": {
          const caller = ownerCaller(identity);
          const body = parseBody(MachineKeyAckBodySchema, await readJson(req, { maxBytes: 1024, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          const acked = machineKeys.ack(params.id!, body.fingerprint);
          if (acked === "unknown") throw new HubError("not_found", "no key recorded for this machine");
          if (acked === "mismatch") throw new HubError("conflict", "that is not this machine's current key fingerprint; reload and check it again");
          // Audit trail: host, fingerprint and token id only, never key material.
          console.error(`hubd: machine key accepted host=${params.id} fingerprint=${body.fingerprint} token=${caller.tokenId}`);
          return send(res, 200, { ok: true });
        }
        case "hubMachineCommand": {
          // Console/browser tokens only; the token was verified against tokens.json on this request (a revoked device is 401 above). Body (sealed key bytes) is never logged or stored.
          ownerCaller(identity); // sealed key.set and restarts: an owner device, like key ack
          const body = parseBody(CommandRequestSchema, await readJson(req, { maxBytes: 128 * 1024, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          const out = await commandHub.run(params.id!, body);
          // The machine started an update: tell consoles to re-read (workerd has no event channel of its own; the hub knows when the answer comes back).
          if (out.status === 200 && (out.body as { ok?: boolean }).ok === true && (body.kind === "update.run" || body.kind === "update.apply")) bus.emitV1("update.state-changed", { state: "started" }, { kind: "system", id: "hub" });
          return sendResult(res, out.status, out.body);
        }
        case "hubPutConsolePresence": {
          // A heartbeat, not a ledger event: no actor, no ledger. Console/browser tokens only; the row is bound to the token.
          const caller = deviceCaller(identity);
          const consoleId = parseBody(ConsolePresenceIdSchema, params.id);
          const body = parseBody(ConsolePresenceBodySchema, await readJson(req, { maxBytes: PRESENCE_CONSOLE_BODY_MAX_BYTES, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          const r = presenceStore.setConsole(caller.tokenId, consoleId, body);
          if (r === "invalid") throw new HubError("invalid_request", "machine is not a valid machine name");
          if (r === "forbidden") throw new HubError("forbidden", "this console entry belongs to another token");
          if (r === "full") throw new HubError("busy", "too many console entries");
          return send(res, 200, { ok: true });
        }
        case "hubSettings": {
          deviceCaller(identity); // console / browser tokens only
          return send(res, 200, buildHubSettings({
            dataDir: opts.dataDir, host, port: opts.socketPath === undefined ? port : undefined, socketPath: opts.socketPath, socketMode: opts.socketMode,
            consoleUrl, inboxRoot, receiptsRoot, kbPollMs: opts.kbPollMs, kbSettleMs: opts.kbSettleMs, receiptPollMs: opts.receiptPollMs,
            eventBufferSize: opts.eventBufferSize, maxEventStreams: opts.maxEventStreams, linkContributionMaxBytes: opts.linkContributionMaxBytes,
            curator: { enabled: true, pollMs: DEFAULT_CURATOR_POLL_MS, ...opts.curator },
            ollama: opts.ollama ?? ollamaFromEnv(),
          }));
        }
        case "hubGraph": {
          const body = await graphBody(identity, url.searchParams.get("workspace") ?? undefined);
          res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
          return void res.end(body);
        }
        case "hubKbGraph": {
          const q = url.searchParams;
          const domain = q.get("domain") ?? undefined;
          const aw = q.get("archivedWork");
          if (aw !== null && aw !== "true" && aw !== "false" && aw !== "1" && aw !== "0") throw new HubError("invalid_request", "archivedWork must be true or false");
          const readable = readableKbDomains(identity);
          if (domain !== undefined) {
            requireKbDomain(identity, domain); // first: a worker cannot probe which domains exist
            if (!listDomainDirs(roots.kbBase).includes(domain)) throw new HubError("not_found", `domain ${domain.slice(0, 60)}`);
          }
          try {
            const body = await kbGraphBody(readable, domain, aw === "true" || aw === "1");
            res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            return void res.end(body);
          } catch (e) {
            if (e instanceof UnknownDomainError) throw new HubError("not_found", `domain ${e.domain.slice(0, 60)}`);
            throw e;
          }
        }
        case "hubKbActivity": {
          // the dispatch scope check (ROUTE_SCOPES) admits owner, device and wolf tokens only
          const q = url.searchParams;
          // `cursor` is the v1 page query's name for the decisions cursor (`before`, kept for older callers).
          return send(res, 200, kbActivity!.read({ since: q.get("since"), before: q.get("cursor") ?? q.get("before"), limit: q.get("limit"), domain: q.get("domain") }));
        }
        case "hubMaintenanceKbRetire": {
          // The live-hub form of `wolfpack hub kb-retire` (decision 0003): the owner retire route's preview, then (unless dry-run) its confirm with the preview's hashes.
          writeActor(req, { ownerOnly: true });
          const body = parseBody(MaintenanceKbRetireBodySchema, await readJson(req, { maxBytes: 64 * 1024, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          if (!kbManage) throw new HubError("kb_unavailable", "kb retire needs the KB manager, which is not running");
          const actor = writeActor(req);
          const base = { ids: body.ids, reason: "kb-retire", ...(body.force ? { force: true } : {}) };
          const pv = await kbManage!.retire(actor, parseBody(KbRetireRequestSchema, base));
          if (body.dryRun) return send(res, 200, pv);
          const expect = Object.fromEntries(pv.entries.map((e) => [e.id, e.hash as string]));
          return send(res, 200, await kbManage!.retire(actor, parseBody(KbRetireRequestSchema, { ...base, confirm: true, expect })));
        }
        case "hubMaintenanceRebuild": {
          // The live-hub form of `wolfpack hub rebuild <sub>` (decision 0003): wraps the /v1/admin/kb/rebuild/* service calls.
          writeActor(req, { ownerOnly: true });
          const body = parseBody(MaintenanceRebuildBodySchema, await readJson(req, { maxBytes: 64 * 1024, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          if (!rebuild) throw new HubError("kb_unavailable", "rebuild needs the hub curator, which is off");
          if (body.sub === "ls") return send(res, 200, rebuild.list());
          if (body.sub === "apply") return send(res, 200, await rebuild!.apply(body.plan!, undefined));
          if (body.sub === "restore") return send(res, 200, await rebuild!.restore(body.domain!, body.stamp!));
          const started = rebuild!.preview(body.domain!, body.flags ?? RebuildFlagsSchema.parse({}));
          if (!body.wait) return send(res, 202, started);
          const deadline = Date.now() + (opts.rebuildWaitMs ?? 600_000);
          let gone = false;
          res.once("close", () => (gone = true));
          for (;;) {
            const job = rebuild!.list().jobs.find((j) => j.jobId === started.jobId);
            if (!job) throw new HubError("not_found", `rebuild job ${started.jobId} is gone; run rebuild ls`);
            if (job.state !== "running") return send(res, 200, { jobId: job.jobId, state: job.state, ...(job.planId ? { planId: job.planId } : {}), ...(job.error ? { error: job.error } : {}) });
            if (gone) return;
            if (Date.now() >= deadline) return send(res, 202, { jobId: job.jobId, state: "running", status: "running" });
            await new Promise((r) => setTimeout(r, 100));
          }
        }
        case "hubKbRebuildPreview": {
          writeActor(req, { ownerOnly: true });
          const body = parseBody(RebuildPreviewRequestSchema, await readJson(req, { maxBytes: 64 * 1024, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          return send(res, 202, rebuild!.preview(body.domain, body.flags));
        }
        case "hubKbRebuildApply": {
          writeActor(req, { ownerOnly: true });
          const body = parseBody(RebuildApplyRequestSchema, await readJson(req, { maxBytes: 64 * 1024, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          return send(res, 200, await rebuild!.apply(body.planId, body.expectFlags));
        }
        case "hubKbRebuildRestore": {
          writeActor(req, { ownerOnly: true });
          const body = parseBody(RebuildRestoreRequestSchema, await readJson(req, { maxBytes: 64 * 1024, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          return send(res, 200, await rebuild!.restore(body.domain, body.stamp));
        }
        case "hubKbRebuildList": {
          writeActor(req, { ownerOnly: true });
          return send(res, 200, rebuild!.list());
        }
        case "hubKbEntry": {
          if (!/^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/.test(params.id)) throw new HubError("invalid_request", "malformed entry id");
          // Only the readable domains are even read, so a forbidden entry is indistinguishable from a missing one (and backlinks never cross the grant).
          const entry = readKbEntry(roots, params.id, { onlyDomains: readableKbDomains(identity) });
          if (!entry) throw new HubError("not_found", "no such entry");
          return send(res, 200, entry);
        }
        case "hubKbManifest": {
          requireKbDomain(identity, params.domain);
          return send(res, 200, revisions.manifest(params.domain));
        }
        case "hubKbManifestDiff": {
          requireKbDomain(identity, params.domain);
          const body = parseBody(KbManifestDiffRequestSchema, await readJson(req, { maxBytes: KB_COMMIT_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          return send(res, 200, revisions.diff(params.domain, body.files, body.maxBytes === undefined ? undefined : Math.min(body.maxBytes, KB_COMMIT_BODY_LIMIT)));
        }
        case "hubEvents": {
          const hdr = req.headers["last-event-id"];
          const cursor = (Array.isArray(hdr) ? hdr[0] : hdr)?.trim() || url.searchParams.get("from")?.trim() || undefined;
          // Activity frames: opt-in (?activity=1) AND a console/browser (device or owner) token. Worker tokens never get them.
          // TODO(multi-person): devices belong to the owner, who sees every domain; when a device can belong to another person,
          // filter frames per domain with domainsOf(identity).
          const wantsActivity = url.searchParams.get("activity") === "1" && !!identity && (identity.kind === "console" || identity.kind === "browser");
          // Query filters (400 before the stream opens) and the token's event scope: worker = wolf; console/browser = device (its row
          // equals owner's); no identity (auth off) = owner; any other kind = deny (null scope: only `resync`). A worker token with an explicit machine:<id> scope = machine;
          // every other worker token (explicit wolf:<name>@<machine>, or a legacy host token) = wolf until F18. A repeated ?types= uses the first value.
          const filter = parseBody(EventsQuerySchema, Object.fromEntries(["types", "workspace"].filter((k) => url.searchParams.has(k)).map((k) => [k, url.searchParams.get(k)!])));
          const scope: EventScope | null = !identity ? { kind: "owner" } : identity.kind === "worker" ? { kind: identity.explicitScope && identity.scope.kind === "machine" ? "machine" : "wolf" } : identity.kind === "console" || identity.kind === "browser" ? { kind: "device" } : null;
          bus.attach(res, cursor, wantsActivity ? { pack: packOf(identity!), bus: activityBus } : undefined, { filter, scope });
          if (tokenId) {
            // Revoked between auth and attach, or later (the watcher): close this stream.
            if (!tokens.ids().includes(tokenId)) return void res.destroy();
            let set = streams.get(tokenId);
            if (!set) streams.set(tokenId, (set = new Set()));
            set.add(res);
            res.once("close", () => set!.delete(res));
          }
          return;
        }
        case "hubActivityIngest": {
          const body = await readJson(req, { maxBytes: ACTIVITY_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 });
          if (!identity?.tokenId) throw new Error("invariant: an authenticated identity always carries its token id"); // a logged 500, never a shared bucket
          if (identity.scope.kind === "wolf") throw new HubError("forbidden", "a wolf token cannot report presence as its machine");
          const who = { tokenId: identity.tokenId, hostId: identity.hostId, worker: identity.kind === "worker" };
          return send(res, 202, activityIngestFn(who, body));
        }
        case "hubUsage": {
          if (identity?.kind !== "worker") deviceCaller(identity); // owner, device and wolf tokens (the dispatch scope check refuses a machine token)
          const q = parseBody(UsageQuerySchema, Object.fromEntries(url.searchParams));
          const { limit, cursor, ...filters } = q;
          return send(res, 200, await usage.list(filters, limit, cursor));
        }
        case "hubUsageStats": {
          if (identity?.kind !== "worker") deviceCaller(identity);
          return send(res, 200, await usage.stats(parseBody(UsageStatsQuerySchema, Object.fromEntries(url.searchParams))));
        }
        case "hubUsagePost": {
          // Deny before the body is read: only device tokens, or a worker token that carries a machine id.
          if (identity?.kind === "worker" ? !identity.hostId : identity?.kind !== "console" && identity?.kind !== "browser") throw new HubError("forbidden", "this token cannot post usage summaries");
          const body = parseBody(UsageSummaryBodySchema, await readJson(req, { maxBytes: USAGE_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          // Owner and device tokens may post for any machine; a machine (worker) token only for its own host id.
          if (identity?.kind === "worker") {
            if (!identity.hostId || identity.hostId !== body.machine) throw new HubError("forbidden", "a machine token can post only its own machine summary");
          } else deviceCaller(identity);
          const ack = await usage.post(body);
          bus.emit({ type: "usage.summary", day: body.day, machine: body.machine, rows: ack.rows });
          return send(res, 200, ack);
        }
        case "hubActivityHistory": {
          // Owner and device tokens see everything; a worker token only the workspaces (= KB domains) its host subscribes to. A workspace it cannot read answers like a missing one.
          const q = parseBody(ActivityHistoryQuerySchema, Object.fromEntries(url.searchParams));
          const readable = identity?.kind === "worker" ? new Set(readableKbDomains(identity)) : undefined;
          const workspaces = q.workspace === undefined ? readable : new Set(!readable || readable.has(q.workspace) ? [q.workspace] : []);
          const page = activityHistory.read({
            ...(workspaces ? { workspaces } : {}),
            ...(q.verb ? { verb: q.verb } : {}),
            ...(q.actor ? { actor: q.actor } : {}),
            ...(q.targetId ? { target: { id: q.targetId, ...(q.targetKind ? { kind: q.targetKind } : {}) } } : {}),
            ...(q.since !== undefined ? { since: q.since } : {}),
            ...(q.until !== undefined ? { until: q.until } : {}),
            ...(q.limit !== undefined ? { limit: q.limit } : {}),
            ...(q.cursor ? { cursor: q.cursor } : {}),
          });
          return send(res, 200, { items: page.rows, next: page.nextCursor ?? null }); // {items, next}: decision 0106
        }
        case "hubActivityStats": {
          if (identity?.kind !== "worker") deviceCaller(identity); // owner, device and wolf tokens (the dispatch scope check refuses a machine token)
          return send(res, 200, { ...activityStats.snapshot(packOf(identity!), (opts.now ?? Date.now)()), ledgerBytes: activityStore.sizeBytes() });
        }
        case "hubActivityPresence": {
          deviceCaller(identity); // device or owner tokens only (403 for a worker token)
          let snap;
          try {
            snap = presence.snapshot(packOf(identity!));
          } catch (e) {
            console.error("hubd: presence snapshot failed:", (e as Error).message);
            snap = { v: 1, pack: packOf(identity!), at: (opts.now ?? Date.now)(), wolves: [], threads: [], subagents: [], owner: [] };
          }
          return send(res, 200, snap);
        }
        case "hubGraduateWork": {
          const tokenActor = writeActor(req);
          requireKnowledge("graduation");
          if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
          let actor = tokenActor;
          if (identity?.kind === "worker") {
            // The old proxy's gate: write-items role and the assignee, and the workspace gate must be none (owner means file a request).
            const named = req.headers["x-wolf"];
            actor = wolfActorFor(tokenActor, typeof named === "string" ? named : undefined);
            const target = loadWorkState(roots).get(params.id as never);
            if (target) {
              gateRole(registry.rolesOf(actor.id), actor.id, target.domain, "write-items");
              gateAssignee(target, actor.id, [{ op: "stage", to: "shipped" }]);
              const gates = (await readWorkspaceShape(opts.dataDir, String(target.domain)).catch(() => undefined))?.gates ?? DEFAULT_WORKSPACE_SHAPE.gates;
              if (gates.graduate !== "none") throw requestForbidden("this workspace needs the owner to approve this; file an approval request (POST /v1/work/:id/requests) instead");
            }
          } else ownerCaller(identity);
          const item = await writeWork(actor, () => graduateItem(roots, params.id));
          return send(res, 200, { item });
        }
        case "hubPreviewGraduation":
        case "hubGraduationStatus":
        case "hubGraduationObservations":
        case "hubConfirmGraduation":
        case "hubGraduateWorkNow": {
          if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
          const item = loadWorkState(roots).get(params.id as never) as { assignee?: string; domain?: string } | undefined;
          if (!item) throw new HubError("not_found", `no work item ${params.id}`);
          const worker = identity?.kind === "worker";
          if (m.name === "hubGraduateWorkNow") {
            if (worker) throw requestForbidden("only the owner can graduate a work item directly");
            ownerCaller(identity);
          }
          const tokenActor = writeActor(req);
          const actor = worker ? wolfActorFor(tokenActor, url.searchParams.get("wolf") ?? undefined) : tokenActor;
          const mutating = m.name !== "hubGraduationStatus" && m.name !== "hubGraduationObservations";
          // Only a wolf (checked below) or an owner device may start or confirm a graduation: a paired non-owner device is neither.
          if (!worker && mutating) ownerCaller(identity);
          if (worker && mutating) {
            requireRole(actor.id, String(item.domain ?? ""), "write-items", "graduate");
            if (item.assignee !== actor.id) throw new HubError("forbidden", `${params.id} is assigned to ${String(item.assignee ?? "nobody")}; only that wolf or the owner can graduate it`);
          }
          if (m.name === "hubGraduationStatus") return send(res, 200, await graduationJobs.status(params.id));
          if (m.name === "hubGraduationObservations") return send(res, 200, await graduationJobs.observations(params.id));
          requireKnowledge("graduation");
          if (m.name === "hubPreviewGraduation") {
            const body = parseBody(GraduationPreviewBodySchema, await readBody(req).catch(() => ({})));
            return send(res, 202, await graduationJobs.start(params.id, body));
          }
          const token = m.name === "hubConfirmGraduation" ? parseBody(GraduationConfirmBodySchema, await readBody(req)).token : undefined;
          const { jobId, preview, tidy, resume } = await graduationJobs.take(params.id, token);
          try {
          const domain = String(item.domain ?? "");
          const gates = (await readWorkspaceShape(opts.dataDir, domain).catch(() => undefined))?.gates ?? DEFAULT_WORKSPACE_SHAPE.gates;
          const direct = !worker || gates.graduate === "none"; // a non-worker caller passed ownerCaller above
          let result: GraduationResult;
          if (direct || resume) {
            const by = { actor: actor.id, device: identity?.tokenId ?? "unknown" };
            const body = { contributions: preview.contributions, ...(preview.summary ? { summary: preview.summary } : {}), via: "work" as const, wolf: String(item.assignee ?? "") || actor.id };
            const { done, closed } = await writeWork(actor, () => approvals.graduateDirect(params.id, body, by, actor.id, tidy));
            for (const c of closed) { bus.emit({ type: "work-request-changed", requestId: c.id, itemId: c.workId, kind: c.kind, status: c.status }); bus.requestDecided(c, done.domain); }
            bus.emit({ type: "work-graduated", itemId: params.id, domain: done.domain, via: done.via });
            announceGraduated(params.id, preview.contributions.map((c) => c.id), done.domain);
            result = { graduated: true, entries: preview.contributions.map((c) => c.id), archived: preview.archive.map((a) => a.id), lateFolded: 0, unbound: 0, closedThreads: [] };
          } else {
            const made = await writeWork(actor, () => approvals.create(params.id, { kind: "graduate", preview: { contributions: preview.contributions, ...(preview.summary ? { summary: preview.summary } : {}), previewId: jobId, ...(tidy ? { tidy } : {}) } } as never, { wolf: actor.id }));
            bus.emit({ type: "work-request-changed", requestId: made.id, itemId: made.workId, kind: made.kind, status: "pending" });
            bus.requestFiled(made, itemDomain(made.workId));
            result = { graduated: false, requestId: made.id, status: "filed", entries: [], archived: [], lateFolded: 0, unbound: 0, closedThreads: [] };
          }
          await graduationJobs.finish(params.id, jobId, result);
          } catch (e) {
            const now = loadWorkState(roots).get(params.id as never) as { graduated?: unknown; archived?: unknown } | undefined;
            if (now?.graduated && now.archived !== true) await graduationJobs.markArchivePending(params.id, jobId, preview, tidy).catch((e2: unknown) => console.warn(`[hubd] graduation ${params.id}: could not record the pending archive: ${e2 instanceof Error ? e2.message : String(e2)}`));
            else if (now?.graduated && now.archived === true) await graduationJobs.clear(params.id).catch(() => undefined);
            graduationJobs.release(params.id);
            throw e;
          }
          return send(res, 200, await graduationJobs.status(params.id));
        }
        case "hubCreateApproval": {
          const tokenActor = writeActor(req);
          if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
          const body = parseBody(CreateApprovalRequestBodySchema, await readBody(req));
          const actor = wolfActorFor(tokenActor, body.wolf);
          const worker = identity?.kind === "worker";
          const made = await writeWork(actor, () => {
            if (worker) {
              const item = loadWorkState(roots).get(params.id as never);
              if (item) requireRole(actor.id, String(item.domain), "write-items", "file an approval request");
              if (item && String(item.assignee ?? "") !== actor.id) throw new HubError("forbidden", `assigned to ${String(item.assignee ?? "nobody")}; only that wolf or the owner can ask for this`);
            }
            // `preview.tidy` is the hub's own (the preview job holds it): a filed request never brings one.
            const { tidy: _drop, ...previewRest } = body.preview ?? ({} as { tidy?: unknown });
            return approvals.create(params.id, body.preview ? { ...body, preview: previewRest as never } : body, { wolf: body.wolf ?? actor.id, ...(body.thread ? { thread: body.thread } : {}) });
          });
          bus.emit({ type: "work-request-changed", requestId: made.id, itemId: made.workId, kind: made.kind, status: "pending" });
          bus.requestFiled(made, itemDomain(made.workId));
          return send(res, 201, { request: made });
        }
        case "hubGraduateDirect": {
          // Explicit even though ownerCaller refuses a worker too: this keeps the `request_forbidden` code (and its message) that a wolf
          // sees on every owner-only work route; ownerCaller alone answers with a different code.
          if (identity?.kind === "worker") throw requestForbidden("only the owner can graduate a work item directly");
          ownerCaller(identity);
          const actor = writeActor(req);
          requireKnowledge("graduation");
          if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
          const body = parseBody(DirectGraduateBodySchema, await readBody(req));
          const by = { actor: actor.id, device: identity?.tokenId ?? "unknown" };
          const { done, closed } = await writeWork(actor, () => approvals.graduateDirect(params.id, body, by, actor.id));
          await graduationJobs.clear(params.id).catch(() => undefined);
          for (const c of closed) { bus.emit({ type: "work-request-changed", requestId: c.id, itemId: c.workId, kind: c.kind, status: c.status }); bus.requestDecided(c, done.domain); }
          bus.emit({ type: "work-graduated", itemId: params.id, domain: done.domain, via: done.via });
          announceGraduated(params.id, body.contributions.map((c) => c.id), done.domain);
          return send(res, 200, done);
        }
        case "hubListApprovals": {
          if (identity?.kind === "worker") throw requestForbidden("a worker token can only file approval requests");
          const status = url.searchParams.get("status") ?? "pending";
          if (!["pending", "approved", "rejected"].includes(status)) throw new HubError("invalid_request", "status must be pending, approved or rejected");
          return send(res, 200, { requests: approvals.list({ status, workId: url.searchParams.get("workId") ?? undefined }) });
        }
        case "hubGetApproval": {
          const r = approvals.get(params.rid);
          if (identity?.kind === "worker" && !(registry.list("wolves") as { name: string; host?: string }[]).some((w) => w.name === r.requestedBy.wolf && w.host === identity.hostId)) throw requestForbidden("not your request");
          return send(res, 200, { request: r });
        }
        case "hubDecideApprovals": {
          if (identity?.kind === "worker") throw requestForbidden("only the owner can decide an approval request");
          ownerCaller(identity);
          const { decisions } = parseBody(DecideRequestsBodySchema, await readBody(req));
          const actor = writeActor(req);
          const by = { actor: actor.id, device: identity?.tokenId ?? "unknown" };
          // One writeWork for the batch; each id has its own try/catch so one failure never aborts the rest.
          const seen = new Set<string>(); // the first occurrence of an id wins
          const outcomes = await writeWork(actor, () => decisions.map((d) => {
            if (seen.has(d.id)) return { id: d.id, ok: false as const, error: { code: "invalid_request", message: "duplicate in batch" } };
            seen.add(d.id);
            try { return { id: d.id, ok: true as const, request: decideRequestOnce(d.id, d.action, by, d.reason) }; }
            catch (e) { return { id: d.id, ok: false as const, error: { code: e instanceof HubError ? e.code : "internal", message: e instanceof Error ? e.message : String(e) } }; }
          }));
          for (const o of outcomes) {
            if (!o.ok) continue;
            try { await announceRequestDecided(o.request); }
            catch (e) { console.warn(`[hubd] announce of decided request ${o.id} failed: ${e instanceof Error ? e.message : String(e)}`); }
          }
          return send(res, 200, { results: outcomes });
        }
        case "hubApproveApproval":
        case "hubRejectApproval": {
          // Owner-only by owner decision (3 Dec, decision 0027): no wolf role decides a request; the `approve` permission is not consulted here.
          if (identity?.kind === "worker") throw requestForbidden("only the owner can decide an approval request");
          ownerCaller(identity);
          let reason: string | undefined;
          if (m.name === "hubRejectApproval") {
            const raw = await readBody(req);
            checkV1Body("POST", "/v1/work/requests/:rid/reject", raw); // the body is `{reason?}` and nothing else
            const r = (raw as { reason?: unknown } | null)?.reason;
            if (typeof r === "string" && r.trim() !== "") reason = r;
          }
          const actor = writeActor(req);
          const by = { actor: actor.id, device: identity?.tokenId ?? "unknown" };
          const done = await writeWork(actor, () => decideRequestOnce(params.rid, m.name === "hubApproveApproval" ? "approve" : "reject", by, reason));
          await announceRequestDecided(done);
          return send(res, 200, { request: done });
        }
        default: {
          // Wolf-scoped routes (threads, memory, KB, graduation, ...) belong to the wolf hosts: tunnelled over the host's link (relay.ts).
          // A worker token must not reach into any host's wolves; console/browser tokens may.
          let wolf = wolfForRoute(params, url.searchParams);
          let hostedWolfQuery: string | undefined;
          let branchCandidates: string[] | undefined;
          if (!wolf && m.name === "getWorkspaceBranches") {
            // The branch tree is read on the wolf that hosts the workspace's checkout: the first subscribed wolf whose host is online.
            const ws = params.id!;
            const subscribed = (registry.list("wolves") as { name: string; domains?: string[] }[]).filter((w) => w.domains?.includes(ws) && !registry.isRetired(w.name));
            if (!subscribed.length) throw new HubError("not_found", `no wolf hosts workspace ${JSON.stringify(ws).slice(0, 60)}`);
            // Several wolves may subscribe to the workspace but only one has its checkout (the others answer 404 "not served"): try the online ones in order.
            // None online: route to the first anyway, so the relay answers its usual 503 machine_offline.
            const online = subscribed.filter((w) => { const h = hostOf(w.name); return h !== undefined && link.presence(h) === "online"; });
            branchCandidates = (online.length ? online : [subscribed[0]!]).map((w) => w.name);
            wolf = branchCandidates[0];
            hostedWolfQuery = wolf;
          }
          const isThread = m.route.path.startsWith("/v1/threads");
          const createsThread = m.name === "createThread";
          if (!wolf && !createsThread && !(isThread && m.name === "listThreads")) throw new HubError("not_found", `no wolf in ${url.pathname}`);
          if (identity && identity.kind === "worker") throw new HubError("forbidden", "a worker token cannot use the console relay");
          let relayPath = url.pathname + url.search; // the routed URL, never raw req.url
          // The branch tree path names no wolf; the machine's workerd routes by the `wolf` query, so name the hosting wolf there.
          if (hostedWolfQuery) relayPath += `${url.search ? "&" : "?"}wolf=${encodeURIComponent(hostedWolfQuery)}`;
          // The v1 memory reads are served at their v1 path; the wolf host still answers them at the older path.
          if (m.name === "hubMemoryStatus" || m.name === "hubMemoryTopics") relayPath = `/v1/wolves/${encodeURIComponent(params.name!)}/memory${m.name === "hubMemoryTopics" ? "/session-topics" : ""}${url.search}`;
          // A JSON write is checked against its v1 body schema BEFORE it is relayed, so a bad body is 400 whether or not the machine is up. The body is read here and handed to the relay.
          let pre: Buffer | undefined;
          const v1 = V1_BY_KEY.get(`${m.route.method} ${m.route.path}`);
          if (v1?.body && m.route.method !== "GET") {
            // Read with the relay's own cap (a submit with base64 images is far above the work-write cap's spirit but within the relay's), not a second limit.
            const raw = await readJson(req, { maxBytes: LINK_RELAY_MAX_BODY, timeoutMs: opts.bodyTimeoutMs ?? 10_000 });
            parseBody(v1.body as never, raw);
            let forward = raw;
            if (createsThread) {
              // POST /v1/threads names its wolf in the body; the machine takes it as the `wolf` query.
              const { wolf: named, ...rest } = raw as { wolf: string };
              wolf = named;
              forward = rest;
              relayPath += `${url.search ? "&" : "?"}wolf=${encodeURIComponent(named)}`;
            }
            pre = Buffer.from(JSON.stringify(forward));
          }
          if (!wolf) return relay.listThreads(res, url.searchParams); // cross-wolf list: fans out to the wolves of online hosts
          if (isThread) {
            // The paged-ask writes are checked here, before the machine hears of them: an unknown field is 400, never forwarded.
            const askSchema = ASK_WRITE_BODIES[m.name];
            if (askSchema) {
              const raw = (pre ? JSON.parse(pre.toString("utf8")) : await readJson(req, { maxBytes: WORK_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 })) ?? {};
              parseBody(askSchema, raw);
              return relay.handleThread(req, res, wolf, relayPath, { body: Buffer.from(JSON.stringify(raw)) });
            }
            return relay.handleThread(req, res, wolf, relayPath, { stream: m.name === "streamThread", ...(pre ? { body: pre } : {}) });
          }
          if (branchCandidates && branchCandidates.length > 1) {
            // Buffer each answer (a branch tree is small); a 404 means "not this wolf's workspace", so move on, and replay the first other answer, or the last 404.
            let last: BufferedRes | undefined;
            for (const name of branchCandidates) {
              const buf = new BufferedRes();
              await relay.handle(req, buf as unknown as ServerResponse, name, relayPath.replace(/wolf=[^&]*$/, `wolf=${encodeURIComponent(name)}`), pre);
              await buf.finished;
              last = buf;
              if (buf.status !== 404) break;
            }
            return last!.replay(res);
          }
          if (m.name === "getMemorySettings" || m.name === "patchMemorySettings") {
            // wolfd has no pack.yaml: overlay the pack's budget for this wolf on its 200 view. Mode `none` (the default) reads as no budget.
            const buf = new BufferedRes();
            await relay.handle(req, buf as unknown as ServerResponse, wolf, relayPath, pre);
            await buf.finished;
            if (buf.status !== 200) return buf.replay(res);
            let view: Record<string, unknown>;
            try { view = JSON.parse(Buffer.concat(buf.chunks).toString("utf8")) as Record<string, unknown>; } catch { return buf.replay(res); }
            let budget: unknown = null;
            try {
              const b = ((await packRoutes.getWolf(wolf)).body.wolf as { budget?: { mode?: string } } | undefined)?.budget;
              if (b && b.mode !== "none") budget = b;
            } catch { return buf.replay(res); } // a wolf not in the pack: the view as wolfd sent it
            const etag = Object.entries(buf.headers).find(([k]) => k.toLowerCase() === "etag")?.[1];
            if (typeof etag === "string") res.setHeader("ETag", etag); // the PATCH's If-Match comes from it
            return send(res, 200, { ...view, budget: { value: budget, source: "pack" } });
          }
          return relay.handle(req, res, wolf, relayPath, pre); // the routed URL, never raw req.url
        }
      }
    }

    server = createServer((req, res) => {
      derive.run(req.headers, () => writerActor.run({}, () => dispatch(req, res))).catch((e: unknown) => {
        if (!(e instanceof HubError)) console.error(`hubd: ${req.method} ${req.url} failed:`, e); // detail stays server-side
        const err = e instanceof HubError ? e : new HubError("engine_error", "internal hub error");
        if (!res.headersSent) { const a = v1Error(err.code, err.message, err.details); send(res, a.status, a.body); }
        else res.end();
      });
    });
    server.on("upgrade", (req, socket, head) => {
      if ((req.url ?? "").split("?")[0] === LINK_PATH) link.handleUpgrade(req, socket, head);
      else {
        socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        socket.destroy();
      }
    });
    await new Promise<void>((resolve, reject) => {
      if (opts.socketPath !== undefined) listenOnSocket(server, opts.socketPath, opts.socketMode ?? DEFAULT_SOCKET_MODE).then((id) => ((socketId = id), resolve()), reject);
      else {
        server.once("error", reject);
        server.listen(opts.port ?? 0, host, () => resolve());
      }
    });
    if (opts.socketPath === undefined) port = (server.address() as AddressInfo).port;
    revisions.start();
    // After listen, not awaited: re-render any domain digest that lists a section or entry the hub no longer has (work-wolfpack-tykEfqy).
    // Delayed a few seconds (unref'd) so startup traffic and the first curator tick go first on a 1-CPU host.
    digestRefreshTimer = setTimeout(() => {
      digestRefreshTimer = undefined;
      void refreshStaleDigests(roots, (fn) => kbWriter!.exclusive(fn)).catch((e) => console.error("hubd: stale digest refresh failed:", e));
    }, DIGEST_REFRESH_DELAY_MS);
    digestRefreshTimer.unref();
    // After the KB writer, the bus and the link exist: a refused start (wolf lease, foreign lane) throws here and releases everything.
    // Default ON (F8). An implicit default never throws: with a custom lane or a fresh wolf-side sweep lease it stays off (an explicit
    // enabled:true still refuses to start, as before).
    const ownLanes = inboxRoot === contributionsRoot(opts.dataDir) && opts.receiptsRoot === undefined;
    const curatorOn = opts.curator?.enabled ?? ownLanes; // a fresh wolf lease does not decide it: each tick skips while the lease lasts
    curator = createCurator({ dataDir: opts.dataDir, roots, inboxRoot, receiptsRoot, commit: (a, r) => kbWriter!.commit(a, r), exclusive: (fn) => kbWriter!.exclusive(fn), emit: (d) => { bus.emit(d); derive.onSweep(d); }, options: { now: opts.now, roleRefusal, ...opts.curator, enabled: curatorOn, ...(opts.curator?.enabled === undefined ? { implicitStart: true } : {}), getSettings: () => kbSettings.effective(), ...(opts.curator?.onSplitDue ? {} : { onSplitDue: (domain: string, list: { id: string; count: number }[]) => (opts.curator?.autoRebuildPreview === true || kbSettings.effective().rebuild.auto ? rebuildRequester.onSplitDue(domain, list).then(() => undefined) : undefined) }) } });
    curator.start();
    kbActivity = createKbActivity({ roots, inboxRoot, receiptsRoot, curator, now: opts.now });
    rebuild = createRebuildService({
      roots, dataDir: opts.dataDir, curator, exclusive: (fn) => kbWriter!.exclusive(fn), scan: () => revisions.scan({ settle: false }),
      createEngine: curatorEngineFactory(opts.curator ?? {}), getEmbedder: curatorEmbedderFactory(roots, opts.curator ?? {}), now: opts.now,
    });
  } catch (e) {
    // Anything between acquire and listening failed. Nothing is queued on this path, so release the lock SYNCHRONOUSLY: a caller
    // that retries the moment this rejects must not still see it held.
    server?.close();
    health?.stop();
    if (opts.socketPath !== undefined) removeSocket(opts.socketPath, socketId);
    stopWatcher();
    revisions.stop();
    void curator?.close();
    kbWriter?.abort(); // synchronous: a caller that retries the moment this rejects must not see the KB lock held
    writerLock.release();
    throw e;
  }
  return {
    dataDir: opts.dataDir,
    roots,
    port,
    url: opts.socketPath !== undefined ? `unix:${opts.socketPath}` : `http://${host}:${port}`,
    get link() {
      return link;
    },
    authenticate: (req) => authenticateFn(req),
    onRevoke: (l) => onRevokeFn(l),
    emitKbChanged: (ids, domain) => bus.emitKbChanged(ids, domain),
    commitKb: (actor, req) => kbWriter!.commit(actor, req),
    runCuratorOnce: async () => curator?.runOnce(),
    pauseCurator: async () => (curator ? curator.pause() : () => undefined),
    scanKb: async (o) => void (await kbWriter!.exclusive(() => revisions.scan(o))),
    onWorkAppended: (listener) => writer.onAppended(listener),
    /** Resolves once the writes already queued have drained and the lock is released. Can take up to 5s if a client holds a connection open (forced close after the grace period). */
    close: () =>
      new Promise<void>((resolve) => {
        hubClosing = true;
        if (digestRefreshTimer) clearTimeout(digestRefreshTimer);
        clearInterval(presenceTimer);
        health?.stop();
        // 1. stop admitting writes (new ones get a retryable `busy`), queue the lock release behind the writes already queued;
        revisions.stop(); // before the KB writer closes
        // The curator drains first (bounded): a tick in flight commits through the KB writer, which must still be open.
        const drained = (curator?.close() ?? Promise.resolve()).then(() => Promise.all([writer.close(), kbWriter!.close(), pendingPromotes?.drain(), kbUsageRef?.close()])).then(() => undefined); // drain: announceGraduated fires a record nobody awaits
        stopWatcher();
        tokensFlush();
        bus.closeAll();
        linkContrib?.stop();
        commandHub.close();
        link.closeAll();
        // 2. stop listening and drop idle connections; in-flight requests finish and get their responses;
        server.close(() => {
          if (opts.socketPath !== undefined) removeSocket(opts.socketPath, socketId);
          void drained.then(() => resolve());
        });
        server.closeIdleConnections?.();
        // bus.closeAll() ended the SSE streams, but a response that has just been ended only counts as idle once its final bytes
        // flush, so the sweep above misses it; sweep again shortly after so shutdown doesn't wait for the 5s forced close.
        setTimeout(() => server.closeIdleConnections?.(), 50).unref();
        // 3. last resort for a stuck client: force-close after a grace period.
        setTimeout(() => server.closeAllConnections?.(), 5_000).unref();
      }),
  };
}

/** A stand-in for ServerResponse that holds the relay's answer so it can be dropped (a 404 from a wolf without the checkout) or replayed. */
class BufferedRes extends EventEmitter {
  status = 0;
  headers: Record<string, unknown> = {};
  chunks: Buffer[] = [];
  headersSent = false;
  writableLength = 0;
  writableFinished = false;
  shouldKeepAlive = false;
  socket = undefined;
  finished: Promise<void>;
  private done!: () => void;
  constructor() { super(); this.finished = new Promise((r) => { this.done = r; }); }
  writeHead(status: number, headers?: Record<string, unknown>) { this.status = status; this.headers = { ...headers }; this.headersSent = true; return this; }
  flushHeaders() {}
  setHeader(k: string, v: unknown) { this.headers[k] = v; }
  write(c: string | Buffer) { this.chunks.push(Buffer.from(c)); return true; }
  end(c?: string | Buffer) { if (c) this.chunks.push(Buffer.from(c)); this.writableFinished = true; this.emit("finish"); this.done(); return this; }
  destroy() { this.emit("close"); this.done(); return this; }
  replay(res: ServerResponse) { res.writeHead(this.status || 502, this.headers as never); res.end(Buffer.concat(this.chunks)); }
}
