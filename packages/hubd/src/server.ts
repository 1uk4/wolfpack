/**
 * hubd: the pack authority. Serves the /v1 protocol's hub-scoped routes from a hub data directory. This ticket: work reads.
 * Later tickets slot into `dispatch` (work writes under the work-writer lock, claim, registry, /v1/events, ...).
 *
 * Auth: every route except POST /v1/pair needs `Authorization: Bearer <device token>` (hashes in <dataDir>/auth/tokens.json). The acting
 * identity comes from the token; nothing else (no API key, no actor header) is accepted. A worker token acts as its host and may act
 * for any active wolf the registry places on that host (see wolfActorFor).
 */
export { assertedActor, readActor, writeActor, SYSTEM_ACTOR } from "./server/actor.js";
export { WORK_BODY_LIMIT } from "./server/http.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { normalizeConsoleUrl } from "./server/pages/pair-page.js";
import { type IncomingMessage, type Server } from "node:http";
import { type KbCommitRequest, type KbCommitResponse, type Actor, type EventActor } from "@wolfpack/protocol";
import { type KbRoots } from "@wolfpack/kb-store/shared";
import { acquireWorkWriterLock, type WriterLock } from "@wolfpack/engine";
import { HubError } from "./server/errors.js";
import { createRouter } from "./server/router.js";
import type { HubCtx } from "./server/context.js";
import { wireActivity } from "./server/wire-activity.js";
import { createHubWriter, wireWork } from "./server/wire-work.js";
import { wireGraduation } from "./server/wire-graduation.js";
import { createLoopAttentionStore } from "./ports/loop-attention.js";
import { wireLoops } from "./server/wire-loops.js";
import { createHubLoopsRoutes, LOOPS_ROUTE_NAMES } from "./server/routes/loops.js";
import { createHubLoopRunRoutes } from "./server/routes/loop-runs.js";
import { wirePack } from "./server/wire-pack.js";
import { wireStores, createHubRegistry } from "./server/wire-stores.js";
import { createHubRebuildRequester, createHubRevisions, wireCurator } from "./server/wire-kb.js";
import { wireAuth } from "./server/wire-auth.js";
import { createHubHttp, listenHub } from "./server/wire-http.js";
import { createAuthRoutes } from "./server/routes/auth.js";
import { createHubEventsRoutes } from "./server/routes/events.js";
import { createHubPackSkillsRoutes } from "./server/routes/pack-skills.js";
import { createHubWorkspacesRoutes } from "./server/routes/workspaces.js";
import { createHubPackRoutes } from "./server/routes/pack.js";
import { createHubConnectionRoutes } from "./server/routes/connections.js";
import { createGoogleClientStore } from "./services/connections/google-client-store.js";
import { createHubGoogleClientRoutes } from "./server/routes/google-client.js";
import { createConnectionStore } from "./services/connections/connection-store.js";
import { createHelperStore } from "./services/helpers/helper-store.js";
import { createGates } from "./server/gates.js";
import { type KbActivity } from "./services/kb/kb-activity.js";
import { removeSocket, type SocketIdentity } from "./server/socket.js";
import { contributionsRoot, hubRoots } from "./ports/layout.js";
import { type RebuildService } from "./services/kb/kb-rebuild.js";
import { createHubHealth, type HubHealth, type PackSummary } from "./services/health/health.js";
import { loadCuratorPlugins, type Curator, type CuratorOptions, type CuratorRun } from "./services/curator/curator.js";
import { createEmbeddingCache, type OllamaConfig } from "@wolfpack/kb-read/kb-match";
import { contributeRefusal, type RegistryWolf } from "./services/contributions/contribute-role.js";
import { type WorkAppendedListener, setRecordLimitsProvider } from "./services/work/work-writes.js";
import { sweepProbeFiles } from "./services/work/work-store-probe.js";
import { type AuthIdentity } from "./services/auth/auth.js";
import { type ThreadRelaySettings } from "@wolfpack/protocol";
import { type PendingPromotes } from "./services/curator/pending-promotes.js";
import { createMachinePresenceEvents } from "./services/registry/machine-presence-events.js";
import { createWorkspaceRoutes } from "./server/routes/workspace-routes.js";
import { type ActivityBus } from "./services/activity/bus.js";
import { type KbUsage } from "./services/kb/kb-usage.js";
import { createActivityIngest } from "./services/activity/ingest.js";
import { createKbWriter, type KbCommitFaults } from "./services/kb/kb-commits.js";
import { refreshStaleDigests } from "./services/kb/kb-digest-refresh.js";
import type { KbRetention } from "@wolfpack/kb-read";
import { type GraphRouteSettings } from "./services/graph/graph-snapshot.js";
import { createRegistry, type RegistrySeed } from "./services/registry/registry.js";
import { createHubWorkRoutes } from "./server/routes/work.js";
import { SYSTEM_ACTOR } from "./server/actor.js";
import { createHubApprovalsRoutes } from "./server/routes/approvals.js";
import { createHubMessageRoutes } from "./server/routes/messages.js";
import { createWolfMessageStore } from "./services/messages/wolf-messages.js";
import { createMessageDelivery, type MessageDelivery } from "./services/messages/delivery.js";
import { createHubSendKeyRoutes } from "./server/routes/send-keys.js";
import { createHubHelperRoutes } from "./server/helper-routes.js";
import { createSendKeyStore } from "./services/send-keys/send-key-store.js";
import { createSendDelivery, type SendDelivery } from "./services/send-keys/send-delivery.js";
import { createSendOutbox } from "./services/send-keys/send-outbox.js";
import { createHubGraduationRoutes } from "./server/routes/graduation.js";
import { createHubKbRoutes } from "./server/routes/kb.js";
import { createHubContributionsRoutes } from "./server/routes/contributions.js";
import { createHubKbGraphRoutes } from "./server/routes/kb-graph.js";
import { createHubRebuildRoutes } from "./server/routes/rebuild.js";
import { createHubActivityRoutes } from "./server/routes/activity.js";
import { createHubSettingsRoutes } from "./server/routes/settings.js";
import { createHubUpdatesRoutes } from "./server/routes/updates.js";
import { createHubPushRoutes } from "./server/routes/push/push.js";
import { wirePush, type HubPush } from "./server/wire-push.js";
import type { PushTransport } from "./services/push/webpush.js";
import { createHubRelayRoutes, createRelayFallback } from "./server/routes/relay.js";
import { createHubWorkObservationsRoutes } from "./server/routes/work-observations.js";
import { createPackRoutes } from "./server/routes/pack-routes.js";
import { createLiveState } from "./services/registry/live-state.js";
import { type LinkContributions } from "./services/contributions/link-contributions.js";
import { type Link, type LinkTimers } from "./services/registry/link.js";
import { recordLimitsOf } from "./services/workspaces/workspace-shapes.js";
import { createLoadHistory } from "./services/registry/load-history.js";
import { createWatchLeases } from "./services/registry/watch-leases.js";
import { createMachinePresence, type MachinePresence } from "./services/registry/machine-presence.js";
import { type CommandHub } from "./services/commands/commands.js";
import { type SttOptions } from "./adapters/stt.js";
import { createKbManage } from "./services/kb/kb-manage.js";
import { createRelay, type Relay } from "./services/relay/index.js";
import { createStaticHost, type StaticHost } from "./server/static-host.js";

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
  /** @internal TEST-ONLY: the gap after a failed wolf message command. */
  messageRetryMs?: number;
  sendRetryMs?: number;
  /** @internal TEST-ONLY: shrink the worker-link heartbeat / dead / hello timers. */
  linkTimers?: Partial<LinkTimers>;
  /** Thread relay settings (ring size, ping, stall, attachment limit, head timeout); each defaults to THREAD_RELAY_DEFAULTS in @wolfpack/protocol. */
  threadRelay?: Partial<ThreadRelaySettings>;
  /** @internal TEST-ONLY: the HTTP call to a push service (default: fetch). */
  pushTransport?: PushTransport;
  /** @internal TEST-ONLY: the fetch the update manifest and release notes use (default: the global fetch). */
  updatesFetch?: typeof fetch;
  /** @internal TEST-ONLY: how often the presence store expires stale rows and fires presence.changed (ms). Default 5000. */
  presenceSweepMs?: number;
  /** @internal TEST-ONLY: how often the loop scheduler looks for due loops, ms (default 15000). */
  loopTickMs?: number;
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
  /** @internal TEST-ONLY: called with the name of each close() step as it runs (pins the shutdown order). Never set it in production. */
  __onCloseStep?: (name: string) => void;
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

export async function createHubServer(opts: HubOptions): Promise<HubServer> {
  if (opts.socketPath !== undefined && (opts.port !== undefined || opts.host !== undefined)) throw new Error("socketPath cannot be combined with port/host");
  // Every model table the hub resolves (curator, sweeps, graduation, KB settings) needs the plug-ins' providers registered first.
  if (opts.curator?.plugins?.length) await loadCuratorPlugins(opts.curator);
  const consoleUrl = opts.consoleUrl ? normalizeConsoleUrl(opts.consoleUrl) : undefined; // throws on a bad URL before anything starts
  const roots = hubRoots(opts.dataDir);
  setRecordLimitsProvider(roots, (workspace, kind) => recordLimitsOf(opts.dataDir, workspace, kind)); // Record caps are workspace settings (F7-5)
  mkdirSync(`${opts.dataDir}/ledger`, { recursive: true });
  // hubd is the ONLY writer of the work ledger. Take the cross-process lock before anything listens; a live second hubd on this
  // dataDir throws here (SandboxError, with a clear message).
  const heldLock = opts.writerLock;
  const ownLock = heldLock ?? acquireWorkWriterLock(opts.dataDir);
  const writerLock = {
    release: () => {
      if (!heldLock) ownLock.release();
    },
  };
  // The write probe never climbs above <kb>/domains, so a fresh hub needs it to exist. Best effort (a read-only store already has it).
  try {
    mkdirSync(`${roots.kbBase}/domains`, { recursive: true });
  } catch {
    /* read-only: nothing to create */
  }
  {
    const n = sweepProbeFiles(roots);
    if (n > 0) console.error(`hubd: removed ${n} stale .probe-* file(s) from the work dirs`);
  } // stale .probe-* files of a crashed write probe
  const revisions = createHubRevisions(opts, { roots, kbWriter: () => kbWriter, link: () => linkRef });
  let linkRef: Link | undefined; // set once the link exists; revisions recorded before that have no one to notify
  let curator: Curator | undefined;
  const DIGEST_REFRESH_DELAY_MS = 5000;
  let digestRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  // The one presence store (F5-5): link reports, console PUTs and the machine/wolf liveness all read it. `bus` is created below; onChange only runs after startup.
  let onPresenceChange: () => void = () => {};
  const machinePresence: MachinePresence = createMachinePresence(opts.now, () => onPresenceChange());
  /** Who caused the current request's pack write (set once the token is verified); no store = the hub itself (startup, timers). */
  const writerActor = new AsyncLocalStorage<{ actor?: EventActor }>(); // one holder per request (run), filled once the token is verified
  const watchHook = { fn: (_on: boolean): void => {} }; // set by wirePack: asks the workers to send / stop live load
  const watchLeases = createWatchLeases({ now: opts.now ?? Date.now, onActive: (on) => watchHook.fn(on) });
  const loadHistory = createLoadHistory(opts.now ?? Date.now);
  const presenceTimer = setInterval(() => {
    machinePresence.sweep();
    watchLeases.sweep();
  }, opts.presenceSweepMs ?? 5000);
  presenceTimer.unref();
  let loopStop: () => Promise<void> = async () => undefined; // the loop scheduler (wireLoops) stops here at shutdown
  const { updateManifests, releaseNotes, machineKeys, stt, prefs, graphPositions, usage, limits, kbSettings, requireKnowledge } = await wireStores(opts);
  let needsYouFlush: () => Promise<void> = async () => undefined;
  let health: HubHealth | undefined; // started inside the start try below, stopped there if startup fails
  let rebuild: RebuildService | undefined; // set with the curator below
  // Sweep autonomy: a from=current preview through the rebuild service (same path as the admin route), then a request for the owner. Never applies.
  let hubClosing = false;
  const rebuildRequester = createHubRebuildRequester(opts, { stopped: () => hubClosing, rebuild: () => rebuild });
  let kbActivity: KbActivity | undefined; // set with the curator below (its on/off state is part of the answer)
  let kbManage: ReturnType<typeof createKbManage> | undefined;
  let kbWriter: ReturnType<typeof createKbWriter> | undefined; // taken inside the start try below, so a failed start releases it
  const writer = createHubWriter(opts, { roots, writerLock });
  const domainCache = new Map<string, string>(); // work item id -> domain
  // Live pack map. One pack per hub today: `packOf` is the single place that maps a caller to its pack (multi-pack = change it here).
  const packId = opts.packId || "default"; // empty counts as unset: an empty `iss` fails the claims schema and would 500 every signed pairing
  const packOf = (_identity: AuthIdentity): string => packId;
  const { activityBus, actorPresence, activityStats, activityStore, activityHistory, derive, bus, workRev, recorded, threadActivity } = wireActivity(opts, {
    roots,
    packId,
    writer,
    domainCache,
    writerActor,
    registry: () => registry,
    onNeedsYouChanged: () => push?.notifier.changed(),
  });
  let registry: ReturnType<typeof createRegistry>;
  let push: HubPush | undefined;
  let wolfActorLate: ((actor: Actor, named?: string) => Actor) | undefined; // set once the request handler (and its wolfActorFor) exists
  const { readBody, writeWork, keyedWrite, workObservations, knownWolfOrThrow, approvals, sweepOrphanRequests, itemDomain, mismatchAnswer, filingFor } =
    wireWork(opts, { roots, writer, domainCache, derive, bus, registry: () => registry, wolfActor: () => wolfActorLate });
  try {
    registry = createHubRegistry(opts, { packId, bus, writerActor, writeWork, roots });
  } catch (e) {
    writerLock.release();
    throw e;
  }
  onPresenceChange = createMachinePresenceEvents(machinePresence, bus);
  const liveState = createLiveState(machinePresence); // the only liveness the machine and wolf routes read
  const packRoutes = createPackRoutes(registry, opts.dataDir, liveState);
  const workspaceRoutes = createWorkspaceRoutes({
    dataDir: opts.dataDir,
    registry,
    wolves: async () => (await registry.readPack())?.wolves ?? {},
    onShapeChanged: (e) => bus.emitV1("workspace.shape-changed", e, writerActor.getStore()?.actor ?? { kind: "system", id: "hub" }, e.workspace),
  });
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
    contributeRefusal(
      (n) => {
        try {
          return { ...(registry.get("wolves", n) as RegistryWolf), roles: registry.rolesOf(n) };
        } catch {
          return undefined;
        }
      },
      wolf,
      domain,
    );
  const receiptsRoot = opts.receiptsRoot ?? join(roots.opsRoot, "receipts");
  let relay!: Relay;
  const staticHost: StaticHost | undefined = opts.staticDir ? createStaticHost(opts.staticDir) : undefined;
  let commandHub!: CommandHub;
  let pendingPromotes: PendingPromotes | undefined;
  let messageDelivery: MessageDelivery | undefined;
  const sendKeys = createSendKeyStore(opts.dataDir, opts.now);
  let sendDelivery: SendDelivery | undefined;
  let onRevokeFn!: (l: (tokenId: string) => void) => () => void;
  const host = opts.host ?? "127.0.0.1";
  try {
    let packSummary: PackSummary | undefined; // built once the link exists (below)
    health = createHubHealth(() => packSummary?.hosts() ?? []);
    kbWriter = createKbWriter({
      dataDir: opts.dataDir,
      roots,
      onChanged: (ids, domain) => {
        bus.emitKbChanged(ids, domain);
        bus.graphChanged(["kb-domain", "kb-entry"]);
        derive.onKb(ids, domain);
      },
      faults: opts.kbFaults,
      onCommitted: (out) => revisions.record(out),
    });
    kbManage = createKbManage({ dataDir: opts.dataDir, roots, commit: (a, r) => kbWriter!.commit(a, r) });
    // Startup scan after KB recovery, before listening: records edits made while the hub was down (and the first-ever baseline).
    await kbWriter.exclusive(() => revisions.init());
    const auth = wireAuth(opts, { packId, presence: actorPresence, packSummary: () => packSummary });
    const { authLimits, tokens, streams, revokeListeners, fireRevoked, authenticate } = auth;
    stopWatcher = auth.stopWatcher;
    tokensFlush = auth.tokensFlush;
    authenticateFn = authenticate;
    onRevokeFn = auth.onRevoke;
    const wiredPack = await wirePack(opts, {
      packId,
      registry,
      tokens,
      authenticate,
      fireRevoked,
      kbSettings,
      machineKeys,
      machinePresence,
      watchLeases,
      loadHistory,
      watchHook,
      actorPresence,
      activityStats,
      activityStore,
      activityBus,
      bus,
      threadActivity,
      recorded,
      domainsOf,
      roleRefusal,
      inboxRoot,
      receiptsRoot,
      relay: () => relay,
      onLink: (l) => {
        linkRef = l;
      },
      onPackSummary: (p) => {
        packSummary = p;
      },
      onReport: (h) => {
        void messageDelivery?.deliver(h);
        sendDelivery?.kick(h); // a wolf restarting on a connected machine gives no presence event
      },
    });
    const { hostOf } = wiredPack;
    kbUsageRef = wiredPack.kbUsage;
    activityIngestFn = wiredPack.activityIngest.ingest;
    linkContrib = wiredPack.linkContrib;
    link = wiredPack.link;
    commandHub = wiredPack.commandHub;
    pendingPromotes = wiredPack.pendingPromotes;
    relay = createRelay({
      onThreadEvent: (wolf, threadId, type) => {
        if (type === "turn-start" || type === "turn-end" || type === "message")
          bus.emitV1("thread.changed", { wolf, threadId, kind: type === "message" ? "message" : "turn" }, { kind: "system", id: "hub" });
      },
      link,
      registry,
      bodyTimeoutMs: opts.bodyTimeoutMs,
      thread: opts.threadRelay,
    });
    revokeListeners.add((id) => link.closeByToken(id));
    const wolfMessages = createWolfMessageStore({
      dataDir: opts.dataDir,
      approvals,
      now: () => new Date(opts.now?.() ?? Date.now()),
      onChange: (m) => void bus.emitV1("message.changed", { messageId: m.id, status: m.status }, { kind: "system", id: "hub" }),
    });
    wolfMessages.reconcile();
    const delivery = createMessageDelivery({
      store: wolfMessages,
      write: (fn) => writeWork(SYSTEM_ACTOR, () => fn()),
      hostOf,
      run: (h, r) => commandHub.run(h, r),
      now: () => new Date(opts.now?.() ?? Date.now()),
      log: (m) => console.error(m),
      ...(opts.messageRetryMs !== undefined ? { retryMs: opts.messageRetryMs } : {}),
    });
    messageDelivery = delivery;
    link.onPresence((h, p) => {
      if (p === "online") void delivery.deliver(h, { force: true });
    });
    /** A new decision: try the recipient's and the sender's machine at once. */
    const messageDecided = (id: string): void => {
      const m = wolfMessages.get(id);
      for (const h of new Set([hostOf(m.to), hostOf(m.from)])) if (h) void delivery.deliver(h, { force: true });
    };
    const sendOutbox = createSendOutbox(opts.dataDir, !sendKeys.damaged);
    const outgoing = createSendDelivery({
      outbox: sendOutbox,
      hostOf,
      run: (h, r) => commandHub.run(h, r),
      keyIsOn: sendKeys.has,
      off: sendKeys.damaged || sendOutbox.damaged,
      now: () => (opts.now ?? Date.now)(),
      ...(opts.sendRetryMs !== undefined ? { retryMs: opts.sendRetryMs } : {}),
    });
    sendDelivery = outgoing;
    link.onPresence((h, p) => {
      if (p === "online") outgoing.kick(h, true);
    });
    const loopAttention = createLoopAttentionStore(join(opts.dataDir, "loops"));
    const {
      announceGraduated,
      needsYou,
      needsYouStore,
      flushObservations,
      graduationJobs,
      readableDomains,
      requireKbDomain,
      readableKbDomains,
      decideRequestOnce,
      announceRequestDecided,
      announceMessageDecided,
    } = wireGraduation(opts, {
      roots,
      connections: () => connections,
      kbSettings,
      workObservations,
      approvals,
      wolfMessages,
      messageDecided,
      bus,
      itemDomain,
      workRev,
      registry: () => registry,
      relay: () => relay,
      commandHub: () => commandHub,
      curator: () => curator,
      pendingPromotes: () => pendingPromotes,
      loopAttention: () => loopAttention.list(),
      loopRun: (workId, runId) => loopRuns.list(workId).find((r) => r.runId === runId),
    });
    const {
      scheduler: loopScheduler,
      store: loopRuns,
      timezone: loopTimezone,
    } = wireLoops(opts, {
      attention: loopAttention,
      roots,
      bus,
      writeWork,
      wolves: () => registry.list("wolves") as { name: string; host?: string }[],
      commandHub: () => commandHub,
    });
    loopScheduler.start();
    loopStop = () => loopScheduler.stop();
    needsYouFlush = needsYouStore.flush;
    const gates = createGates({ registry: () => registry, tokens, roots, dataDir: opts.dataDir, readBody });
    const { wolfActorFor } = gates;
    wolfActorLate = wolfActorFor;

    const helperStore = createHelperStore(opts.dataDir, opts.now);
    const connections = createConnectionStore(opts.dataDir, opts.now, () => bus.needsYouChanged(), {
      google: true,
      helpers: {
        dataDir: opts.dataDir,
        store: helperStore,
        hostOf: (wolf) => hostOf(wolf),
      },
    });
    const googleClient = createGoogleClientStore(opts.dataDir);
    const pruneConnections = () => {
      const wolves = registry.list("wolves") as { name: string; status?: string }[];
      try {
        connections.keepOnly(new Set(wolves.filter((w) => w.status === "active").map((w) => w.name)));
      } catch (e) {
        console.error(`hubd: removing a gone wolf's connections failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    if (await registry.readPack().catch(() => undefined)) pruneConnections();
    registry.onChange(pruneConnections);
    // A gone wolf's keys go off, so a namesake does not inherit them. Judged on the pack as read: a failed read switches nothing off.
    const pruneSendKeys = async () => {
      try {
        const pack = await registry.readPack();
        if (!pack || outgoing.off) return;
        const here = new Set(Object.entries(pack.wolves).flatMap(([name, w]) => (w.status === "retired" ? [] : [name])));
        if (sendKeys.removeWhere((k) => !here.has(k.wolf))) outgoing.prune();
      } catch {
        console.error("hubd: switching off a gone wolf's send keys failed");
      }
    };
    await pruneSendKeys();
    registry.onChange(() => void pruneSendKeys());
    registry.onChange(() => {
      void registry
        .readPack()
        .then((pack) => pack && connections.asks.settle(pack.serviceBlocks ?? []))
        .catch((e) => console.error(`hubd: voiding newly blocked calls failed: ${e instanceof Error ? e.message : String(e)}`));
    });

    push = await wirePush({ dataDir: opts.dataDir, needsYou, tokens, now: opts.now, transport: opts.pushTransport });

    const kbMatchCache = createEmbeddingCache();
    const ctx: HubCtx = {
      dataDir: opts.dataDir,
      tokens,
      gates,
      authLimits,
      consoleUrl,
      readBody,
      now: () => (opts.now ?? Date.now)(),
      roots,
      keyedWrite,
      writeWork,
      filingFor,
      mismatchAnswer,
      knownWolfOrThrow,
      sweepOrphanRequests,
      itemDomain,
      approvals,
      wolfMessages,
      sendKeys,
      sendDelivery: outgoing,
      announceMessageDecided,
      workObservations,
      flushObservations,
      requireKbDomain,
      readableKbDomains,
      requireKnowledge,
      workRev,
      graduationJobs,
      announceGraduated,
      announceRequestDecided,
      decideRequestOnce,
      connections,
      helpers: helperStore,
      packRoutes,
      workspaceRoutes,
      writerActor,
      fireRevoked,
      activityBus,
      packOf,
      streams,
      readableDomains,
      machinePresence,
      watchLeases,
      loadHistory,
      loopScheduler,
      loopRuns,
      loopTimezone,
      loopAttention,
      machineKeys,
      bus,
      bodyTimeoutMs: opts.bodyTimeoutMs,
      kbSettings,
      opts,
      inboxRoot,
      kbMatchCache,
      revisions,
      domainsOf,
      roleRefusal,
      graphPositions,
      usage,
      limits,
      activityHistory,
      activityStore,
      actorPresence,
      activityStats,
      host,
      needsYou,
      push,
      prefs,
      stt,
      receiptsRoot,
      updateManifests,
      releaseNotes,
      liveState,
      hostOf,
      get health() {
        return health;
      },
      get registry() {
        return registry;
      },
      get link() {
        return link;
      },
      get relay() {
        return relay;
      },
      get port() {
        return port;
      },
      get activityIngestFn() {
        return activityIngestFn;
      },
      get rebuild() {
        return rebuild;
      },
      get kbActivity() {
        return kbActivity;
      },
      get kbUsageRef() {
        return kbUsageRef;
      },
      get kbWriter() {
        return kbWriter;
      },
      get curator() {
        return curator;
      },
      get kbManage() {
        return kbManage;
      },
      get commandHub() {
        return commandHub;
      },
    };
    const router = createRouter<HubCtx>();
    router.register(createAuthRoutes());
    router.register(createHubPackRoutes());
    router.register(createHubConnectionRoutes(googleClient));
    router.register(createHubGoogleClientRoutes(googleClient));
    router.register(createHubEventsRoutes());
    router.register(createHubWorkspacesRoutes());
    router.register(createHubPackSkillsRoutes());
    router.register(createHubWorkRoutes());
    router.register(createHubApprovalsRoutes());
    router.register(createHubMessageRoutes());
    router.register(createHubSendKeyRoutes());
    router.register(createHubHelperRoutes());
    router.register(createHubGraduationRoutes());
    router.register(createHubWorkObservationsRoutes());
    router.register(createHubLoopRunRoutes());
    router.register(createHubLoopsRoutes());
    router.register(createHubKbRoutes());
    router.register(createHubContributionsRoutes());
    router.register(createHubKbGraphRoutes());
    router.register(createHubRebuildRoutes());
    router.register(createHubActivityRoutes());
    router.register(createHubSettingsRoutes());
    router.register(createHubUpdatesRoutes());
    router.register(createHubPushRoutes());
    router.register(createHubRelayRoutes());
    router.fallback(createRelayFallback());

    server = createHubHttp(opts, { health: () => health, staticHost, authenticate, writerActor, wolfActorFor, derive, router, ctx, link: () => link });
    const listening = await listenHub(server, opts, host);
    socketId = listening.socketId;
    if (listening.port !== undefined) port = listening.port;
    revisions.start();
    push.notifier.start();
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
    const wiredKb = wireCurator(opts, {
      roots,
      inboxRoot,
      receiptsRoot,
      kbSettings,
      revisions,
      bus,
      derive,
      roleRefusal,
      rebuildRequester,
      kbWriter: () => kbWriter,
      onCurator: (c) => {
        curator = c;
      },
    });
    kbActivity = wiredKb.kbActivity;
    rebuild = wiredKb.rebuild;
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
    /** Resolves once the writes already queued have drained and the lock is released. Can take up to 5s if a client holds a connection open (forced close after the grace period). Rejects, once everything was tried, if a part failed to close. */
    close: () =>
      new Promise<void>((resolve, reject) => {
        hubClosing = true;
        const at = <T>(name: string, v: T): T => {
          opts.__onCloseStep?.(name);
          return v;
        };
        const failed: string[] = [];
        const closing: Promise<void>[] = [];
        const tried = (name: string, closePart: () => unknown): Promise<void> => {
          const part = (async () => {
            try {
              await closePart();
            } catch (e) {
              failed.push(name);
              console.error(`hubd: closing ${name} failed: ${e instanceof Error ? e.message : String(e)}`);
            }
          })();
          closing.push(part);
          return part;
        };
        if (digestRefreshTimer) clearTimeout(digestRefreshTimer);
        clearInterval(presenceTimer);
        const loopStopped = tried("loops", () => loopStop());
        void tried("health", () => at("health", health?.stop()));
        // 1. stop admitting writes (new ones get a retryable `busy`), queue the lock release behind the writes already queued;
        void tried("revisions", () => at("revisions", revisions.stop())); // before the KB writer closes
        // The curator drains first (bounded): a tick in flight commits through the KB writer, which must still be open.
        const drained = Promise.all([loopStopped, tried("curator", () => curator?.close())])
          .then(() =>
            Promise.all([
              tried("writer", () => at("writer", writer.close())),
              tried("kbWriter", () => at("kbWriter", kbWriter!.close())),
              tried("pendingPromotes", () => at("pendingPromotes", pendingPromotes?.drain())),
              tried("messageDelivery", () => at("messageDelivery", messageDelivery?.drain())),
              tried("kbUsage", () => at("kbUsage", kbUsageRef?.close())),
            ]),
          )
          .then(() => undefined); // drain: announceGraduated fires a record nobody awaits
        void tried("curator", () => at("curator", drained));
        void tried("sendDelivery", () => sendDelivery?.stop());
        void tried("sendKeys", () => sendKeys.flush());
        void tried("needsYouStore", () => needsYouFlush());
        void tried("push", () => push?.notifier.stop());
        void tried("watcher", () => at("watcher", stopWatcher()));
        void tried("tokens", () => at("tokens", tokensFlush()));
        void tried("bus", () => at("bus", bus.closeAll()));
        void tried("linkContrib", () => at("linkContrib", linkContrib?.stop()));
        void tried("commandHub", () => at("commandHub", commandHub.close()));
        void tried("link", () => at("link", link.closeAll()));
        // 2. stop listening and drop idle connections; in-flight requests finish and get their responses;
        void tried("server", () => at("server", 0));
        server.close(() => {
          if (opts.socketPath !== undefined) removeSocket(opts.socketPath, socketId);
          void Promise.all([drained, ...closing]).then(() => (failed.length ? reject(new Error(`hub close failed: ${failed.join(", ")}`)) : resolve()));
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
