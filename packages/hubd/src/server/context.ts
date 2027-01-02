import type { IncomingMessage, ServerResponse } from "node:http";
import type { Actor, EventActor } from "@wolfpack/protocol";
import type { AsyncLocalStorage } from "node:async_hooks";
import type { createWorkspaceRoutes } from "./routes/workspace-routes.js";
import type { ActivityBus } from "../services/activity/bus.js";
import type { TokenStore } from "../services/auth/auth.js";
import type { AuthLimits } from "./auth-limits.js";
import type { Gates } from "./gates.js";
import type { AuthIdentity } from "../services/auth/auth.js";
import type { createEventBus } from "../services/events/events.js";
import type { HubHealth } from "../services/health/health.js";
import type { Link } from "../services/registry/link.js";
import type { CommandHub } from "../services/commands/commands.js";
import type { MachineKeys } from "../services/registry/machine-keys.js";
import type { createPackRoutes } from "./routes/pack-routes.js";
import type { MachinePresence } from "../services/registry/machine-presence.js";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import type { createWorkWriter } from "../services/work/work-writes.js";
import type { ConflictCtx } from "../services/work/work-conflict.js";
import type { createApprovalStore } from "../services/work/work-approvals.js";
import type { WolfMessageStore } from "../services/messages/wolf-messages.js";
import type { createWorkObservationStore } from "../services/work/work-observations.js";
import type { createGraduationJobs } from "../services/graduation/graduation-job.js";
import type { createActivityStats } from "../services/activity/stats.js";
import type { createRegistry } from "../services/registry/registry.js";
import type { createKbSettingsStore } from "../services/kb/kb-settings.js";
import type { HubOptions } from "../server.js";
import type { createKbManage } from "../services/kb/kb-manage.js";
import type { Curator } from "../services/curator/curator.js";
import type { createEmbeddingCache } from "@wolfpack/kb-read/kb-match";
import type { createKbWriter } from "../services/kb/kb-commits.js";
import type { createKbRevisions } from "../services/kb/kb-revisions.js";
import type { KbUsage } from "../services/kb/kb-usage.js";
import type { createGraphPositionsStore } from "../services/graph/graph-positions.js";
import type { KbActivity } from "../services/kb/kb-activity.js";
import type { RebuildService } from "../services/kb/kb-rebuild.js";
import type { createActivityIngest } from "../services/activity/ingest.js";
import type { createLimitsStore } from "../services/usage/limits.js";
import type { createUsageStore } from "../services/usage/usage.js";
import type { createActivityHistory } from "../services/activity/history.js";
import type { createActivityStore } from "../services/activity/store.js";
import type { createActorPresence } from "../services/activity/actor-presence.js";
import type { createNeedsYou } from "../services/activity/needs-you.js";
import type { createPrefsStore } from "../services/settings/prefs.js";
import type { createStt } from "../adapters/stt.js";
import type { createManifestFetcher } from "@wolfpack/client/runtime";
import type { createReleaseNotes } from "../services/updates/release-notes.js";
import type { createLiveState } from "../services/registry/live-state.js";
import type { Relay } from "../services/relay/index.js";

/**
 * What a route handler can reach. It starts minimal and grows as handlers move out of `createHubServer`'s closure.
 * A closure value that handlers change (e.g. `workRevision`) goes in through a box or a method here, never as a copied value.
 */
export interface HubCtx {
  readonly dataDir: string;
  readonly tokens: TokenStore;
  readonly gates: Gates;
  /** Pair-failure and device-mutation limiters; `stop()` ends the sweeper (called from close). */
  readonly authLimits: AuthLimits;
  /** The normalised console URL for the pair page, when configured. */
  readonly consoleUrl: string | undefined;
  readonly readBody: (req: IncomingMessage) => Promise<unknown>;
  /** The hub clock (`opts.now`), read per call. */
  readonly now: () => number;
  readonly connections: import("../services/connections/connection-store.js").ConnectionStore;
  readonly helpers: import("../services/helpers/helper-store.js").HelperStore;
  /** The pack/machine/wolf route service (a reference). */
  readonly packRoutes: ReturnType<typeof createPackRoutes>;
  /** Tells revoke listeners a token id is gone (a reference). */
  readonly fireRevoked: (id: string) => void;
  /** The KB domains an identity may read; undefined = all (a reference). */
  readonly readableDomains: (id: AuthIdentity) => Set<string> | undefined;
  readonly machinePresence: MachinePresence;
  readonly loadHistory: import("../services/registry/load-history.js").LoadHistory;
  /** Console live-load watch leases. */
  readonly watchLeases: import("../services/registry/watch-leases.js").WatchLeases;
  /** The loop scheduler (work-wolfpack-lTlf2Is): loop run results land here. */
  readonly loopScheduler: import("../services/loops/loop-scheduler.js").LoopScheduler;
  /** The loop run history (list, current, recent7d), for routes that read runs. */
  readonly loopRuns: import("../ports/loop-runs.js").LoopRunStore;
  readonly loopAttention: import("../ports/loop-attention.js").LoopAttentionStore;
  readonly loopTimezone: () => string;
  readonly machineKeys: MachineKeys;
  readonly bus: ReturnType<typeof createEventBus>;
  /** The guarded activity bus (a reference). */
  readonly activityBus: ActivityBus;
  /** Maps a caller to its pack (a reference). */
  readonly packOf: (identity: AuthIdentity) => string;
  /** Open SSE responses per token id, so a revoke can close them (a shared mutable Map, by reference). */
  readonly streams: Map<string, Set<ServerResponse>>;
  /** The workspace CRUD service (a reference). */
  readonly workspaceRoutes: ReturnType<typeof createWorkspaceRoutes>;
  /** The per-request writer-actor holder (an AsyncLocalStorage, by reference; `getStore()` is read per request). */
  readonly writerActor: AsyncLocalStorage<{ actor?: EventActor }>;
  readonly bodyTimeoutMs: number | undefined;
  /** Getters: assigned during startup, read per request. */
  readonly health: HubHealth | undefined;
  readonly registry: ReturnType<typeof createRegistry>;
  readonly link: Link;
  readonly commandHub: CommandHub;
  /** Work-write plumbing, all references to the single definitions in createHubServer. */
  readonly roots: KbRoots;
  readonly keyedWrite: (
    req: IncomingMessage,
    pathname: string,
    actor: Actor,
    status: number,
    raw: unknown,
    fn: (ctx: ConflictCtx) => unknown,
    gate?: () => Promise<void>,
  ) => Promise<{ status: number; body: unknown }>;
  readonly writeWork: ReturnType<typeof createWorkWriter>["write"];
  readonly filingFor: (req: IncomingMessage, actor: Actor, worker: boolean) => any;
  readonly mismatchAnswer: { status: number; body: unknown };
  readonly knownWolfOrThrow: (n: string) => void;
  readonly sweepOrphanRequests: () => void;
  readonly itemDomain: (id: string) => string | undefined;
  readonly approvals: ReturnType<typeof createApprovalStore>;
  readonly wolfMessages: WolfMessageStore;
  readonly sendKeys: import("../services/send-keys/send-key-store.js").SendKeyStore;
  readonly sendDelivery: import("../services/send-keys/send-delivery.js").SendDelivery;
  readonly announceMessageDecided: (out: any) => Promise<void>;
  readonly workObservations: ReturnType<typeof createWorkObservationStore>;
  readonly flushObservations: (itemId: string) => Promise<any>;
  readonly requireKbDomain: (id: AuthIdentity | undefined, domain: string) => void;
  readonly readableKbDomains: (id: AuthIdentity | undefined) => string[];
  readonly requireKnowledge: (what: string) => void;
  /** The work revision (graph cache key part) as a box: `ctx.workRev.n++` on a landed write. One source of truth. */
  readonly workRev: { n: number };
  readonly graduationJobs: ReturnType<typeof createGraduationJobs>;
  readonly announceGraduated: (itemId: string, contributionIds: string[], domain: string | undefined) => void;
  readonly announceRequestDecided: (done: any) => Promise<void>;
  readonly decideRequestOnce: (
    rid: string,
    action: "approve" | "reject",
    by: { actor: string; device: string },
    reason?: string,
    staged?: import("../services/contributions/contributions.js").StagedContributions,
  ) => any;
  readonly kbSettings: ReturnType<typeof createKbSettingsStore>;
  readonly opts: HubOptions;
  readonly kbManage: ReturnType<typeof createKbManage> | undefined;
  readonly curator: Curator | undefined;
  readonly inboxRoot: string;
  readonly kbMatchCache: ReturnType<typeof createEmbeddingCache>;
  readonly kbWriter: ReturnType<typeof createKbWriter> | undefined;
  readonly revisions: ReturnType<typeof createKbRevisions>;
  readonly kbUsageRef: KbUsage | undefined;
  readonly domainsOf: (wolf: string) => string[] | undefined;
  readonly roleRefusal: (wolf: string, domain: string) => string | undefined;
  readonly graphPositions: ReturnType<typeof createGraphPositionsStore>;
  readonly kbActivity: KbActivity | undefined;
  readonly rebuild: RebuildService | undefined;
  readonly activityIngestFn: ReturnType<typeof createActivityIngest>["ingest"];
  readonly usage: ReturnType<typeof createUsageStore>;
  readonly limits: ReturnType<typeof createLimitsStore>;
  readonly activityHistory: ReturnType<typeof createActivityHistory>;
  readonly activityStore: ReturnType<typeof createActivityStore>;
  readonly actorPresence: ReturnType<typeof createActorPresence>;
  readonly activityStats: ReturnType<typeof createActivityStats>;
  readonly host: string;
  readonly needsYou: ReturnType<typeof createNeedsYou>;
  readonly push: import("./wire-push.js").HubPush;
  readonly prefs: ReturnType<typeof createPrefsStore>;
  readonly stt: ReturnType<typeof createStt>;
  readonly receiptsRoot: string;
  readonly port: number;
  readonly updateManifests: Record<"stable" | "main", ReturnType<typeof createManifestFetcher>>;
  readonly releaseNotes: ReturnType<typeof createReleaseNotes>;
  readonly liveState: ReturnType<typeof createLiveState>;
  readonly relay: Relay;
  readonly hostOf: (wolf: string) => string | undefined;
}
