/**
 * WolfServer: serves the /v1 protocol for ONE wolf on 127.0.0.1, over many engine conversations: its home thread plus
 * feature threads. Each thread is a ThreadRuntime (thread.ts) holding its own running slot, buffers, subscribers, card
 * tracker and watch; routes look the thread up.
 * Mirrors the StubServer's semantics (packages/protocol/src/stub/server.ts); the contract suite is the definition
 * of correct.
 *
 * Architecture:
 * - One watcher per thread (see thread.ts for the pump). The wolf-wide activity stream (thread-status, card events
 *   of every thread) has its own id space and bounded replay buffer here.
 * - Feature threads are persisted in `<den>/wolfd/threads.json` and re-attached at startup.
 * Limits: a queued follow-up cannot be dropped by abort (the engine owns the queue).
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_NAME_HEADER,
  AnswerCardBodySchema,
  SaveCardPageBodySchema,
  SubmitCardBodySchema,
  CardNoteBodySchema,
  BindCardTextBodySchema,
  PutThreadFocusBodySchema,
  ThreadModelSchema,
  CreateThreadBodySchema,
  GraduationConfirmBodySchema,
  ERROR_HTTP_STATUS,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  SubmitBodySchema,
  ThreadPatchSchema,
  KeepLocalBodySchema,
  PromoteBodySchema,
  WolfFlushObservationsBodySchema,
  WolfGraduationBusyBodySchema,
  WolfGraduationPromoteBodySchema,
  CompactBodySchema,
  type ThreadSettings,
  type ThreadSettingsResponse,
  type ThreadTier,
  type ConsolidateResponse,
  type ErrorCode,
  type GraduationResult,
  type LastPromote,
  type LastConsolidate,
  type ConsolidateStartedResponse,
  type PromoteResponse,
  type WolfEvent,
  type AnyThreadSummary,
  type ThreadWorkspace,
  type ThreadColor,
  type WolfSummary,
} from "@wolfpack/protocol";
import { matchWolfdRoute } from "./route-names.js";
import {
  type EngineConversation,
} from "../engine/index.js";
import { graduationActionsFor, memoryActionsFor, registerThreadRunningCheck, unregisterThreadRunningCheck, THREAD_RUNNING_MESSAGE, type MemoryActions, type ThreadRunningCheck } from "../memory/actions.js";
import { runningReasonFor } from "./graduation-busy.js";
import { createPromotedLedger, type PromotedLedger } from "./graduation-promoted.js";
import { disposeMemoryEvents, memoryEventsFor, type MemoryEventBus } from "../memory/events.js";
import { memoryActivityListener, startMemoryObserveBeat } from "./activity-memory.js";
import { getPoolStats } from "../memory/consolidation.js";
import type { KbRoots } from "@wolfpack/kb/shared";
import { UnknownDomainError, buildKbGraph, listDomainDirs, readKbEntry } from "@wolfpack/kb/graph";
import { readDenTopics, recordOwnerMessage } from "@wolfpack/memory";
import { startPendingRetry } from "./pending-retry.js";
import { readPool } from "../memory/consolidation.js";
import { workHub } from "./work-hub.js";
import { pooledKeys, fetchWorkItem, fetchWorkSources, isTopicId, isWorkId, memoryState, readBound, readMemoryNode, readMemoryObservations, readMemoryStatus, readMemoryTree, readMemoryTopic, readSessionTopics, setTopicKeepLocal, readWorkList, readWorkRecord, type MemoryReadConfig } from "./memory-read.js";
import { focusThread } from "./focus.js";
import { FocusClassifier, type ClassifierModelRequest } from "./classifier.js";
import { prepareSocketPath } from "./socket.js";
import type { AskBridge } from "../extensions/ask.js";
import { diagramPath } from "../diagrams.js";
import { AttachmentError, loadAttachment, storeAttachment } from "./attachments.js";
import { pendingNotices, workApiReader } from "./task-notice.js";
import { WolfSettingsStore, SettingsError } from "./wolf-settings.js";
import { patchMemorySettings, readMemorySettingsView } from "./memory-settings.js";
import { buildMemoryPlan } from "./memory-plan.js";
import { DEFAULT_CONSOLIDATION, type ModelTable } from "@wolfpack/engine";
import { WorkspaceCleanupPlanBodySchema, WorkspaceCleanupApplyBodySchema, WorkspaceRebuildPlanBodySchema, WorkspaceRebuildBodySchema, PutWolfSettingsBodySchema, RevealBodySchema, PRESENCE_MAX_THREADS, type CardAnswers, type PresenceFocus, type PresenceThread, type SubmitAck } from "@wolfpack/protocol";
import { dropHiddenAnswers, validateAnswers } from "./cards.js";
import { postStartRejectionCount } from "../crash-guard.js";
import { baseHealth, createLagMonitor, stampedVersion, type LagMonitor } from "@wolfpack/protocol/health-lag";
import { HttpError } from "./http-error.js";
import { PROMPTS, PROMPT_MAX_BYTES, PromptWriteError, hasOriginalIdentity, overridePath, promptDef, promptEtag, resetPromptOverride, resolvePrompt, writePromptOverride } from "@wolfpack/agents";
import type { PromptBlock } from "./context.js";
import { CORE_SYSTEM_MAPS } from "./system-maps/index.js";
import { MEMORY_PROMPT_CONTRACTS, readOnlyCatalog, type ToolInfo } from "./prompt-catalog.js";
import { GraduationJobs } from "./graduation-jobs.js";
import { ActivityTap } from "./activity-tap.js";
import type { ActivityPublisher } from "./activity-publisher.js";
import { watchApprovals, type ApprovedRequest, type HubEventsTarget } from "./hub-approvals.js";
import { flushWorkObservations } from "./hub-observations.js";
import { GitInfo } from "./workspace-info.js";
import { activeThreadsByCwd, parallelFolderNotice } from "./parallel-folder.js";
import type { ThreadCostSource } from "./thread-cost.js";
import { readFrameFile, statFrame } from "./frames.js";
import { ThreadRuntime, type WolfEventDraft } from "./thread.js";
import type { ThreadHost } from "./thread-tools.js";
import { createWorkspaceEvents, type WorkspaceEvents } from "./workspace-events.js";
import { createWorkspaceOps, type WorkspaceOps } from "./workspace-ops.js";
import { workspaceListing } from "./workspace-listing.js";
import { HOME_THREAD_WORKSPACE, createContextCache, createWorkspaceNameCache, contextRoots, maxActiveRoots, watcherBudget, loadContexts, resolveContext, threadWorkspace, workspaceTreeOf, type WsContext } from "./workspace-contexts.js";
import { createWorkspaceApiState, resolveRepoParam, viewValidated, workspaceBaseDiff, workspaceDiff, workspaceFile, workspaceTree, threadChangeList, threadChangeSet, type WorkspaceApiDeps } from "./workspace-api.js";
import { createBranchIndex, type BranchIndex, type Owner } from "./branches/index.js";
import { createChangeTracker, createIgnore, sweepChangeSnapshots, type ChangeTracker } from "./changes/index.js";
import { createWatcher } from "./changes/watcher.js";
import { createViewedRoots } from "./viewed-roots.js";
import { clearChangeHook, setChangeHook, type ChangeHook } from "../engine/change-hook.js";
import { SubagentManager, cwdMoveNote, type SubagentOptions } from "./subagents.js";
import { gitOk, type Workspace } from "@wolfpack/workspaces";
import { markConversationThread } from "../engine/fence.js";
import { readFeatureClosed, readFocus, unfocusOnGraduation, writeFocus, writeThreadAutoShip } from "@wolfpack/memory";
import { convThreadsFile, createConvThreadMap } from "@wolfpack/usage";
import type { ThreadReviewBridge } from "./thread-review-tool.js";
import { endOfFeatureText } from "./end-of-feature.js";
import { AUTOSHIP_KEY, BRANCH_BASE_KEY, readDirective } from "./body-directives.js";
import { prUrlOf } from "./thread-review-tool.js";
import { sessionSizesByType } from "./session-sizes.js";
import { withThreadMessageMarker } from "./thread-message-marker.js";
import { effectiveThreadModel } from "./thread-model-resolve.js";
import { setThreadArchived, type SavedThread, focusFeature, claimEndOfFeature, releaseEndOfFeature, featureInfo, featureThreadId, loadHomeSettings, loadThreadModel, saveThreadModel, loadThreads, removeThread, saveHomeSettings, saveThread, setThreadSettings, settingsOfSaved, unfocusThread } from "./threads.js";

export interface WolfServerOptions {
  /** Wolf name: used as the protocol wolf id/name and in the thread id `<name>/home`. */
  name: string;
  /** Runs before a home or feature thread starts any turn (owner submit, wakeup, handoff): wolfd refreshes the workspace instructions and reconfigures when their revision changed. Never fails the turn. */
  beforeSubmit?: (threadId: string) => void | Promise<void>;
  /** The hub said a workspace instructions doc or standard changed (event `workspace.instructions-changed`). */
  onInstructionsChanged?: (ev: { workspace: string; name: string; revision: number; deleted: boolean }) => void;
  /** @internal test seam: runs just before a handoff records the opener on a thread; a throw fails that save (and only that save). */
  beforeOpenerSave?: (threadId: string) => void | Promise<void>;
  host?: string;
  /** The home conversation. */
  conversation: EngineConversation;
  /** Creates and reopens the conversations behind feature threads. Unset: this wolf refuses to host feature threads. */
  conversations?: ThreadConversations;
  /** Subagents: where their roster lives and how their conversations are created. Unset: this wolf has no spawn tools' manager. */
  subagents?: SubagentOptions & { bridge?: { manager?: SubagentManager } };
  /** The home thread's handoff tools (thread_open, threads_list): the server fills in their host. Unset: the tools refuse. */
  threadBridge?: { host?: ThreadHost };
  /** The ask tools' view of thread state (ask_revise validation, hold-your-turn). Unset: the ask tools find none. */
  askBridge?: AskBridge;
  /** thread_review's view of the feature threads (status, branch, last reply, open asks). Unset: the tool finds no threads. */
  threadReviewBridge?: ThreadReviewBridge;
  /** How long submit/abort wait for the event pump to observe the effect. Default 5000. */
  settleTimeoutMs?: number;
  /** Stall watchdog: abort a running turn silent for this many ms (no model events, no tool running). Default 120000; 0 disables. */
  stallTimeoutMs?: number;
  /** The wolf's den: its MemoryEvent bus feeds `GET /v1/wolves/:name/events`. Omitted: that stream stays empty. */
  den?: string;
  /** Whether the memory extension is installed on this wolf; picks the `memory_unavailable` message. Unset: generic. */
  memoryExtension?: boolean;
  /**
   * KB roots resolved at startup (sandbox-aware: KB_BASE / KB_OPS from the effective env, den-local state under the
   * den). Unset when the wolf has none. The KB routes (graph, entries, pipeline) read from here.
   */
  kbRoots?: KbRoots;
  /** This wolf is the librarian (wolf.yaml `memory.librarian`): reported as `librarian` on its summary. */
  librarian?: boolean;
  /** Memory settings for the read-only memory status route. Unset: sandbox off, default thresholds. */
  memoryConfig?: MemoryReadConfig;
  /** The wolf's resolved model table: prices the memory plan with the model consolidation really uses. Unset: loaded from env. */
  modelTable?: ModelTable;
  /** The Work API client settings (effective WORK_ENDPOINT / WORK_TOKEN) behind the work Record route. */
  work?: { endpoint?: string; token?: string; perWolf?: boolean };
  /** The hub's event stream: an approved graduation request closes the feature thread live. Unset: closing waits for closedReasonOf. */
  hubEvents?: HubEventsTarget;
  /** Live pack map: publishes activity events to the hub (fire and forget). Unset: nothing is published. */
  activity?: ActivityPublisher;
  // ---- header git tree ----
  /** The wolf.yaml this wolfd runs from: the /settings routes read and edit it. Unset: they answer 404. */
  configFile?: string;
  /** The environment the wolf runs with, for the /settings env-name report and workspace rebuild keys. Unset: no keys resolve for rebuilds (process.env is never used). */
  env?: NodeJS.ProcessEnv;
  /** Workspace rebuild settings (wolf.yaml `worktree:`). `validateOrigin` is a construction-time test seam, never read from a request. */
  workspaceOps?: { workspacesRoot?: string; storeDir?: string; pnpmPath?: string; validateOrigin?: (origin: string) => boolean };
  /** Restart this wolfd (exit so the supervisor starts it again). Unset = nothing supervises it: /settings/restart answers 409. */
  restart?: () => void;
  /** A restart is refused until the process has been up this long (default 60000): systemd's start limit is 5 per 300s. */
  restartMinUptimeMs?: number;
  /** Process uptime in ms. Default process.uptime(); a test seam. */
  uptimeMs?: () => number;
  /** The wolf's home dir: where `agent/prompts/<id>.md` overrides live. Unset: /prompts answers 404. */
  wolfHome?: string;
  /** wolf.yaml `identity:` (absolute) when set: the file the running wolf reads its identity from instead of `<wolf-home>/agent/AGENTS.md`. */
  identityFile?: string;
  /** The system-prompt blocks wolfd built at start-up (read-only in /prompts). */
  promptBlocks?: readonly PromptBlock[];
  /** The tools wolfd registered, with their descriptions (read-only in /prompts). */
  toolInfos?: readonly ToolInfo[];
  /** The wolf's workspace (the home thread's cwd): its git state is the home thread's `workspace`. Unset: home reports none. */
  workspace?: string;
  /** The hub id of this wolf's workspace (workspace.yaml name, folder id or directory name); the branch tree is served for this id only. */
  workspaceId?: string;
  /** The work domains this wolf serves; branch work ids use the domain only when there is exactly one. */
  domains?: string[];
  /** How long git answers behind `workspace` stay cached. Default 5000. */
  gitCacheMs?: number;
  /** Adapter capabilities of the wolf's workspace. `status: false` (folder adapter): no thread reports git state. Unset: git. */
  capabilities?: { isolate?: boolean; status?: boolean; history?: boolean };
  // ---- /header git tree ----
  /** The model each tier resolves to on this wolf (a hint shown beside the tier picker). */
  tierModels?: Partial<Record<ThreadTier, string>>;
  /** The pi provider each tier resolved to (the settings view carries it so the console knows what the wolf runs on). */
  tierProviders?: Partial<Record<ThreadTier, string>>;
  /** Called with faults the pump cannot surface over HTTP. */
  onError?: (error: unknown) => void;
  /** One fast-model completion for the focus classifier (classifier.ts). Unset: the classifier raises no cards. */
  classifierModel?: (req: ClassifierModelRequest) => Promise<string>;
  /** Called after every finished turn on any thread (wolfd uses it to feed the usage ledger). Must not throw. */
  onTurnEnd?: (conversationId: string) => void;
  /** Per-thread usage totals for the cost route (thread-cost.ts). Unset: every thread reads as zero usage. */
  threadCosts?: ThreadCostSource;
}

/** How feature threads get their engine conversations (new ones, and the persisted ones again after a restart). */
export interface ThreadConversations {
  create(): Promise<EngineConversation>;
  get(id: string): Promise<EngineConversation | undefined>;
  /** Switch a conversation to a model tier (configure with the tier's resolved model). Unset: no tier switching. */
  setTier?(conv: EngineConversation, tier: ThreadTier, stored?: { provider: string; id: string } | null): Promise<void>;
}

/** Release version: VERSION next to the bundle (the desktop app's <runtime>/wolfd/VERSION), else packages/harness/VERSION (`pnpm runtime:update` stamp), else the release tarball root VERSION (src/wolfd and dist/wolfd sit four levels below it), else <package.json>-dev. */
export const WOLFD_VERSION_STAMPS = [new URL("./VERSION", import.meta.url), new URL("../../VERSION", import.meta.url), new URL("../../../../VERSION", import.meta.url)];
const WOLFD_VERSION = stampedVersion(WOLFD_VERSION_STAMPS, new URL("../../package.json", import.meta.url));
const WOLF_EVENT_BUFFER = 256;
const MEMORY_KEEPALIVE_MS = 20_000;
const MEMORY_STREAM_MAX_BUFFER = 1_000_000;

const GRADUATED_MESSAGE = "This feature has graduated; its thread is read-only history. Start a new feature or use home.";
const ARCHIVED_MESSAGE = "This feature was archived; its thread is read-only history. Start a new feature or use home.";
/** The reason a thread the owner closed by hand carries (the console tells it from GRADUATED_MESSAGE by this text). */
export const CLOSED_BY_OWNER = "Closed by you";

export class WolfServer {
  private readonly name: string;
  private readonly host: string;
  private readonly settleMs: number;
  private readonly http: Server;
  private baseUrl = "";
  private socketPath: string | undefined;

  /** Every thread this wolf serves, home first. */
  private readonly threads = new Map<string, ThreadRuntime>();
  /** The focus classifier (needs a den). */
  private classifier: FocusClassifier | undefined;
  private classifierSeq = 0;
  private readonly homeId: string;
  private readonly opening = new Map<string, Promise<{ summary: AnyThreadSummary; created: boolean }>>();
  private homeCreated = false;
  private readonly memoryBus?: MemoryEventBus;
  /** The manual consolidation in flight, and how the last one ended (in memory: gone after a restart). */
  private consolidating: { jobId: string } | null = null;
  private lastConsolidate: LastConsolidate | null = null;
  private unsubMemoryActivity: (() => void) | undefined;
  private readonly subagents?: SubagentManager;
  // wolf-scoped activity stream (thread-status, card events): own id space, bounded replay buffer
  /** Starts at 1: a baseline carries the current cursor as its id, and ids are positive. */
  private wolfSeq = 1;
  /** Per-process epoch in the SSE id (`<boot>:<seq>`): a cursor from another process is stale, whatever its number. */
  private readonly boot = randomUUID().slice(0, 8);
  private wolfBuffer: WolfEvent[] = [];
  private readonly wolfSubs = new Set<(ev: WolfEvent) => void>();
  private closing = false;
  /** Started once listening succeeds (a failed start leaves nothing running); stopped in close(). */
  private lag: LagMonitor | undefined;
  // ---- header git tree ----
  private readonly gitInfo: GitInfo;
  // ---- /header git tree ----

  private readonly activityTap: ActivityTap | undefined;
  /** Live change sets (edit journal, watcher, snapshots under <den>/changes). Read by the Workspace API: listSets, getSet, on("change"). */
  readonly changes: ChangeTracker | undefined;
  /** Branch tree of the workspace (worktrees, stats, health). Lazy: no git runs until tree() is called. */
  readonly branches: BranchIndex | undefined;
  private changeHook: ChangeHook | undefined;
  private readonly changeSets = new Map<string, Promise<string | undefined>>();

  constructor(private readonly opts: WolfServerOptions) {
    this.name = opts.name;
    this.activityTap = opts.activity ? new ActivityTap(opts.activity, (id) => this.threads.get(id)?.threadSummary(), undefined, (id) => this.threads.get(id)?.waitingCount ?? 0, (id) => (this.opts.den ? readFocus(this.opts.den, id)?.workspace : undefined) || undefined) : undefined;
    this.activityTap?.startWolfBeat(opts.name);
    this.host = opts.host ?? "local";
    this.settleMs = opts.settleTimeoutMs ?? 5000;
    if (opts.den) this.memoryBus = memoryEventsFor(opts.den, opts.name);
    if (opts.den && opts.activity && this.memoryBus) {
      const den = opts.den;
      const mem = {
        wolf: opts.name,
        poolTokens: async () => (await getPoolStats(den)).tokens,
        capacity: opts.memoryConfig?.consolidation.threshold ?? DEFAULT_CONSOLIDATION.threshold,
      };
      const unsubBus = this.memoryBus.subscribe(memoryActivityListener(opts.activity, mem));
      // Report the pool size at startup and every few minutes, so the console has a bar for a wolf that is quiet.
      const stopBeat = startMemoryObserveBeat(opts.activity, mem);
      this.unsubMemoryActivity = () => { unsubBus(); stopBeat(); };
    }
    this.homeId = `${this.name}/home`;
    if (opts.den) {
      const den = opts.den;
      const tracker = createChangeTracker({ denDir: den, watchDelayMs: 5000, log: (m) => console.warn(`[wolfd] ${m}`) });
      this.changes = tracker;
      this.branches = createBranchIndex({ tracker, owners: () => this.branchOwners() });
      const hook: ChangeHook = {
        touch: async (threadId, abs, signal) => { const id = await this.changeSetOf(threadId); if (id && !signal?.aborted) await tracker.noteTouch(id, abs, signal); },
        bash: async (threadId, phase) => { const id = await this.changeSetOf(threadId); if (id && phase === "after") await tracker.noteBash(id); },
      };
      this.changeHook = hook;
      setChangeHook(hook);
    }
    this.gitInfo = new GitInfo(opts.gitCacheMs ?? 5000);
    if (opts.subagents && opts.den) {
      const { bridge, ...sub } = opts.subagents;
      this.subagents = new SubagentManager(
        {
          name: this.name,
          den: opts.den,
          settleMs: this.settleMs,
          thread: (id) => this.threads.get(id),
          knownThread: (id) => this.threads.has(id) || (opts.den ? loadThreads(opts.den).some((t) => t.id === id) : false),
          threadOfConversation: (cid) => [...this.threads.values()].find((t) => t.conv.id === cid),
          attachChild: async (summary, conv) => {
            const t = this.makeThread(summary, conv);
            try {
              await t.attach();
            } catch (e) {
              this.threads.delete(summary.id);
              await t.close().catch(() => {});
              throw e;
            }
            return t;
          },
          detachChild: async (id) => {
            const t = this.threads.get(id);
            t?.supersedePending(); // Only discard/close supersedes a child's cards (a stopped or failed child keeps them; answering resumes it).
            void this.classifier?.drop(id).catch(() => undefined);
            this.threads.delete(id);
            // A resumed child opens a fresh set; one it shared with its parent (same root) is the parent's to close.
            const setId = this.changeSets.get(id);
            this.changeSets.delete(id);
            if (setId) void setId.then((sid) => { if (sid && this.changes?.getSet(sid)?.threadId === id) this.changes.closeSet(sid); });
            await t?.close();
          },
          emitWolf: (d) => this.emitWolf(d),
          onError: (e) => this.opts.onError?.(e),
          featureComplete: (t, featureId) => this.endOfFeature(t, featureId),
        },
        {
          ...sub,
          workStage: sub.workStage ?? (async (id) => {
            const r = await fetchWorkItem(id, this.opts.work ?? {});
            return r.kind === "ok" ? r.item.stage : undefined;
          }),
        },
      );
      if (bridge) bridge.manager = this.subagents;
    }
    if (opts.threadBridge) {
      const work = () => this.opts.work ?? {};
      const domainOf = (id: string) => /^work-([^-]+)-/.exec(id)?.[1] ?? "";
      opts.threadBridge.host = {
        threadOf: (cid) => {
          const t = [...this.threads.values()].find((x) => String(x.conv.id) === String(cid));
          return t ? { id: t.summary.id, kind: t.summary.kind } : undefined;
        },
        item: async (id) => {
          if (!isWorkId(id)) return { ok: false, message: "malformed work item id" };
          const r = await fetchWorkItem(id, work());
          if (r.kind === "ok") return { ok: true, title: r.item.title || id, ...(r.item.kind ? { kind: r.item.kind } : {}), domain: r.item.domain || domainOf(id) };
          if (r.kind === "not_found") return { ok: false, message: "no such work item" };
          if (r.kind === "error") return { ok: false, message: r.message };
          return { ok: true, title: id, domain: domainOf(id) };
        },
        handoffPreview: async (id) => {
          const base = await this.branchBaseOf(id);
          const auto = await this.autoshipOf(id);
          const notice = base.notice ?? (auto.problem ? `auto-ship not read: ${auto.problem}; card per task` : undefined);
          return { ...(base.ref ? { baseRef: base.ref } : {}), autoship: auto.on, ...(notice ? { notice } : {}) };
        },
        open: async (id, firstPrompt, openerThreadId) => {
          const r = await this.openFeatureThread(id);
          return { ...(await this.handoff(r, { firstPrompt, openerThreadId })), created: r.created };
        },
        featureThreads: () => {
          const saved = this.opts.den ? loadThreads(this.opts.den) : []; // once per call, not per row
          return [...this.threads.values()].filter((t) => t.summary.kind === "feature").map((t) => ({ ...t.threadSummary(), ...this.baseRefOf(t.summary.id, saved) }));
        },
        // "steer": an idle thread starts a turn, a busy one has the text steered into the running turn (never interrupted).
        message: async (workId, text) => {
          const t = this.threads.get(featureThreadId(this.name, workId));
          if (!t) throw new HttpError("not_found", `${workId} has no feature thread; open one with thread_open first`);
          await this.assertOpen(t);
          return (await t.submit(withThreadMessageMarker(text, { from: "home", to: workId }), "steer", [])).disposition;
        },
        // To the opener's home thread (the home that handed the feature off), else the home thread; also a note on the feature.
        reportHome: async (fromConversationId, text) => {
          const from = [...this.threads.values()].find((x) => String(x.conv.id) === String(fromConversationId));
          const workId = from?.summary.kind === "feature" ? from.summary.boundWorkItem : undefined;
          if (!from || !workId) throw new HttpError("invalid_request", "report_home works from a feature thread only");
          const home = this.threads.get(this.homeId);
          let target = from.summary.openerThreadId ? this.threads.get(from.summary.openerThreadId) : undefined;
          let fellBack = false;
          if (target) {
            try { await this.assertOpen(target); } catch { target = undefined; } // a closed opener cannot take a report
          }
          if (!target) { target = home; fellBack = Boolean(from.summary.openerThreadId); }
          if (!target) throw new HttpError("engine_error", "this wolf has no home thread to report to");
          await this.assertOpen(target);
          const suffix = fellBack ? " (opener thread gone, delivered to home)" : "";
          await target.submit(withThreadMessageMarker(`Report from ${workId}: ${text}${suffix}`, { from: workId, to: "home", ...(fellBack ? { fallback: "opener-gone" as const } : {}) }), "steer", []);
          const noted = await this.noteOnFeature(workId, `Report home: ${text}`);
          return { to: target.summary.id, noted, fellBack };
        },
      };
    }
    if (opts.askBridge) {
      // Ids compare as strings (a conversation id may be a number). Threads are registered before their conversation can run a turn,
      // so the only fail-open window is attach() itself; no fail-closed branch, it would wedge a thread whose attach failed.
      const threadOf = (cid: string) => [...this.threads.values()].find((t) => String(t.conv.id) === String(cid));
      opts.askBridge.host = {
        reviseTarget: (cid, callId) => threadOf(cid)?.reviseTarget(callId) ?? { problem: "ask_revise: this conversation has no questionnaire." },
      };
    }
    if (opts.threadReviewBridge) {
      opts.threadReviewBridge.host = {
        facts: async (cid, workId) => {
          const caller = [...this.threads.values()].find((c) => String(c.conv.id) === String(cid));
          if (caller?.summary.kind !== "home") return { refusal: "thread_review is for the home thread only." };
          const t = this.threads.get(featureThreadId(this.name, workId));
          if (!t) return undefined;
          const { lastReply, openAsks } = t.reviewView();
          const summary = await this.withWorkspace(t.threadSummary());
          const lastCommit = summary.workspace?.isWorktree ? (await gitOk(summary.workspace.path, ["log", "-1", "--format=%h %s"]).catch((e) => { this.opts.onError?.(e); return ""; })).trim() : "";
          return {
            status: summary.status ?? "idle",
            ...(lastCommit ? { lastCommit } : {}),
            ...this.baseRefOf(t.summary.id),
            ...(t.settings.autoShip ? { autoship: true } : {}),
            ...(summary.workspace?.branch ? { branch: summary.workspace.branch } : {}),
            ...(summary.openerThreadId ? { openerThreadId: summary.openerThreadId } : {}),
            openedByCaller: summary.openerThreadId === caller.summary.id,
            ...(summary.closed ? { closed: true } : {}),
            ...(lastReply ? { lastReply } : {}),
            openAsks,
          };
        },
      };
    }
    if (opts.den) this.classifier = this.buildClassifier(opts.den);
    this.makeThread({ id: this.homeId, wolf: this.name, kind: "home", title: "Home", ...(opts.den ? { settings: loadHomeSettings(opts.den) } : {}) }, opts.conversation);
    this.http = createServer((req, res) => {
      this.handle(req, res).catch((e) => {
        if (!res.headersSent) {
          this.sendError(res, e instanceof HttpError ? e : new HttpError("engine_error", e instanceof Error ? e.message : "unexpected error"), req);
        } else res.end();
      });
    });
    // Explicit, never 0 (disabled): a stalled upload must not hold a socket forever. SSE streams are unaffected (the request is complete).
    this.http.headersTimeout = 30_000;
    this.http.requestTimeout = 120_000;
  }

  get url(): string {
    return this.baseUrl;
  }

  private get home(): ThreadRuntime {
    return this.threads.get(this.homeId)!;
  }

  /** Attach every thread's watcher (home, then the persisted feature threads) and start pumping. Call before listen(). */
  async attach(): Promise<void> {
    await this.home.attach();
    this.mirrorAutoShip(this.home);
    // A store with history already has its home thread: createThread then answers 200, not 201.
    this.homeCreated = this.home.hadHistory;
    const { den, conversations } = this.opts;
    if (!den) return;
    // One registry load, errors reported once: the sweep reuses it and never reads (or moves aside) the file itself.
    const rows = loadThreads(den, (e) => this.opts.onError?.(e));
    // Snapshots of threads that are no longer live are leftovers of a crash or an old run.
    void sweepChangeSnapshots(den, [this.homeId, ...rows.map((t) => t.id)]).catch((e) => this.opts.onError?.(e));
    if (!conversations) return;
    for (const saved of rows) {
      // One bad thread must not keep the wolf from starting: report it, leave it unregistered, carry on.
      try {
        const conv = await conversations.get(saved.conversationId);
        if (!conv) {
          this.opts.onError?.(new Error(`thread ${saved.id}: conversation ${saved.conversationId} is gone`));
          continue;
        }
        const summary: AnyThreadSummary = { id: saved.id, wolf: this.name, kind: "feature", title: saved.title, boundWorkItem: saved.workItemId, ...(saved.openerThreadId ? { openerThreadId: saved.openerThreadId } : {}), settings: settingsOfSaved(saved), ...(saved.archived ? { archived: true } : {}) };
        const t = this.makeThread(summary, conv);
        this.mirrorAutoShip(t);
        const reason = saved.closedReason ?? (await this.closedReasonOf(saved.workItemId, saved.id));
        if (reason) this.markClosed(t, reason, false);
        else if (!readFocus(den, saved.id)) {
          // Upgrade: a thread saved before focus files existed has no focus (the old binding file is no longer read). The feature's
          // domain is the middle part of `work-<domain>-<id>`, as the hub set it at create; no hub call at startup.
          const domain = /^work-([^-]+)-/.exec(saved.workItemId)?.[1];
          if (domain) focusFeature(den, saved.id, { workId: saved.workItemId, domain });
        }
        try {
          await t.attach();
        } catch (e) {
          this.threads.delete(saved.id);
          await t.close().catch(() => {});
          throw e;
        }
      } catch (e) {
        this.opts.onError?.(new Error(`thread ${saved.id} not attached: ${e instanceof Error ? e.message : String(e)}`));
      }
    }
    // Children last: their parents are attached now, so a result nobody took yet can be delivered.
    await this.subagents?.recover();
  }

  async listen(port = 0): Promise<string> {
    await new Promise<void>((resolve, reject) => {
      this.http.once("error", reject);
      this.http.listen(port, "127.0.0.1", () => resolve());
    });
    this.lag ??= createLagMonitor();
    this.startApprovalWatch();
    this.startPendingRetry();
    this.registerRunningCheck();
    this.baseUrl = `http://127.0.0.1:${(this.http.address() as AddressInfo).port}`;
    return this.baseUrl;
  }

  /** Listen on a unix socket (dir 0700; stale file removed, live one refused). Returns `unix:<path>`. */
  async listenSocket(path: string): Promise<string> {
    await prepareSocketPath(path);
    await new Promise<void>((resolve, reject) => {
      this.http.once("error", reject);
      this.http.listen(path, () => resolve());
    });
    this.lag ??= createLagMonitor();
    this.startApprovalWatch();
    this.startPendingRetry();
    this.registerRunningCheck();
    this.socketPath = path;
    this.baseUrl = `unix:${path}`;
    return this.baseUrl;
  }

  async close(): Promise<void> {
    this.closing = true;
    if (this.changeHook) clearChangeHook(this.changeHook);
    this.stopApprovalWatch?.();
    this.stopPendingRetry?.();
    this.unsubMemoryActivity?.();
    if (this.opts.den && this.runningCheck) unregisterThreadRunningCheck(this.opts.den, this.runningCheck);
    this.activityTap?.stop(); // queues wolf-offline
    void this.opts.activity?.stop().catch(() => {});
    this.lag?.stop();
    this.http.closeAllConnections();
    await new Promise<void>((resolve) => this.http.close(() => resolve()));
    if (this.socketPath) rmSync(this.socketPath, { force: true });
    this.subagents?.close();
    this.branches?.close();
    this.wsOps?.close();
    this.viewedRoots?.closeAll();
    for (const t of this.threads.values()) await t.close();
    if (this.opts.den) disposeMemoryEvents(this.opts.den);
  }

  // ------------------------------------------------------------ threads

  private emitWolf(draft: WolfEventDraft): void {
    this.activityTap?.onWolfEvent(draft as { type: string });
    const full = { ...draft, id: ++this.wolfSeq, wolf: this.name, at: new Date().toISOString() } as WolfEvent;
    this.wolfBuffer.push(full);
    if (this.wolfBuffer.length > WOLF_EVENT_BUFFER) this.wolfBuffer.shift();
    for (const s of [...this.wolfSubs]) s(full);
  }

  /**
   * The thread's change set, opened on first use (first write or bash), so spawning a thread or a worktree does no tracker
   * work and takes no snapshot. A sub-agent's set points at its parent's set. A tracker failure is reported and tracking skipped.
   */
  private changeSetOf(threadId: string): Promise<string | undefined> {
    const known = this.changeSets.get(threadId);
    if (known) return known;
    const p: Promise<string | undefined> = (async () => {
      const tracker = this.changes;
      const t = this.threads.get(threadId);
      if (!tracker || !t) return undefined;
      try {
        const where = await this.locate(t);
        if (!where) return undefined;
        const rec = t.summary.kind === "subagent" ? this.subagents?.recordOf(threadId) : undefined;
        const parentSetId = rec ? await this.changeSetOf(rec.parentThreadId) : undefined;
        // Same-root child (a sub-agent without its own worktree) shares the parent's cwd, so writes cannot be told apart:
        // it has no set of its own and its changes are part of the parent's set.
        const parentSet = parentSetId ? tracker.getSet(parentSetId) : undefined;
        if (parentSet && parentSet.root === where.dir) return parentSetId;
        const work = t.summary.boundWorkItem;
        const opened = tracker.openSet({ threadId, root: where.dir, watch: true, ...(where.base ? { baseRef: where.base } : {}), ...(parentSetId ? { parentSetId } : {}), ...(work ? { workIds: [work] } : {}) });
        // The thread was closed while the set was opening: nobody will close it later.
        if (!this.changeSets.has(threadId)) { tracker.closeSet(opened.id); return undefined; }
        return opened.id;
      } catch (e) {
        this.opts.onError?.(e);
        return undefined;
      }
    })().then((id) => { if (!id && this.changeSets.get(threadId) === p) this.changeSets.delete(threadId); return id; });
    this.changeSets.set(threadId, p);
    return p;
  }

  /** Deps of the Workspace API read routes: registered roots are the wolf workspace plus every known thread / sub-agent worktree. */
  private wsEvents?: WorkspaceEvents;
  private wsOps?: WorkspaceOps;
  private workspaceEvents(): WorkspaceEvents {
    return (this.wsEvents ??= createWorkspaceEvents({
      boot: this.boot, changes: this.changes, branches: this.branches,
      sets: () => [...this.threads.keys()].flatMap((id) => this.changes?.listSets(id) ?? []).map((s) => ({ setId: s.id, version: s.version ?? 0 })),
    }));
  }
  /** Rebuild and cleanup ops (owner devices only; hubd scopes the routes). Keys come from the wolf's effective env, never process.env. */
  private parseOpsBody<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { message?: string }[] } } }, raw: unknown): T {
    const r = schema.safeParse(raw);
    if (!r.success) throw new HttpError("invalid_request", `invalid body: ${r.error.issues[0]?.message ?? "see the route schema"}`);
    return r.data;
  }

  /** Optional `repo=<rel path>` query: the op runs on that repo inside the body's workspace root. */
  private async withRepo<T extends { root: string }>(body: T, url: URL): Promise<T> {
    const repo = url.searchParams.get("repo");
    return repo ? { ...body, root: (await resolveRepoParam(this.workspaceApi(), body.root, repo)) ?? body.root } : body;
  }
  private workspaceOps(): WorkspaceOps {
    const o = this.opts.workspaceOps;
    return (this.wsOps ??= createWorkspaceOps({
      api: () => this.workspaceApi(),
      ...(this.opts.den ? { den: this.opts.den } : {}),
      workspacesRoot: o?.workspacesRoot ?? join(this.opts.wolfHome ?? dirname(this.opts.configFile ?? "."), "workspaces"),
      ...(o?.storeDir ? { storeDir: o.storeDir } : {}),
      ...(o?.pnpmPath ? { pnpmPath: o.pnpmPath } : {}),
      ...(o?.validateOrigin ? { validateOrigin: o.validateOrigin } : {}),
      keyStore: (n) => this.opts.env?.[n],
      emit: (ev) => this.workspaceEvents().publish(ev),
    }));
  }
  private readonly wsNameCache = createWorkspaceNameCache();
  private ctxCache?: ReturnType<typeof createContextCache>;
  private workspacesRootDir(): string | undefined {
    return this.opts.workspaceOps?.workspacesRoot ?? (this.opts.wolfHome || this.opts.configFile ? join(this.opts.wolfHome ?? dirname(this.opts.configFile ?? "."), "workspaces") : undefined);
  }
  /** Every workspace under the wolf's workspaces root (config, never ~), and their repo roots; rescanned in the background after 10 s. */
  private ctxs(): ReturnType<typeof createContextCache> {
    return (this.ctxCache ??= createContextCache({
      scan: () => { const root = this.workspacesRootDir(); const contexts = loadContexts(root, this.name); return { contexts, roots: contextRoots(contexts, root) }; },
      onRefresh: () => this.wsNameCache.clear(),
    }));
  }
  private contexts(): Map<string, WsContext> { return this.ctxs().contexts(); }
  private defaultContext(): WsContext | undefined {
    const ws = this.opts.workspace;
    return [...this.contexts().values()].find((c) => c.dir === ws || (ws && ws.startsWith(c.dir + "/")));
  }
  private viewedRoots?: ReturnType<typeof createViewedRoots>;
  /** Watchers only for workspace roots the console is viewing (released after 10 idle minutes); never for merely discovered workspaces. */
  private viewRoot(root: string | null): void {
    if (!root) return;
    try {
      this.viewedRoots ??= createViewedRoots({
        clock: { now: Date.now, setTimeout: (f, ms) => { const h = setTimeout(f, ms); h.unref?.(); return h; }, clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout) },
        max: maxActiveRoots(),
        startWatch: (r, onChange) => createWatcher({ root: r, isIgnored: createIgnore({ root: r }), onFlush: () => onChange(), budget: watcherBudget(maxActiveRoots()), log: (m) => console.warn(`[wolfd] ${m}`) }),
        onChange: (r) => { const pre = r.endsWith("/") ? r : r + "/"; for (const d of [r, ...this.ctxs().roots().filter((x) => x.startsWith(pre))]) this.branches?.invalidate(d); },
      });
      this.viewedRoots.touch(root);
    } catch { /* a tracker failure never blocks a request */ }
  }
  private readonly wsApiState = createWorkspaceApiState();
  private workspaceApi(): WorkspaceApiDeps {
    return { changes: this.changes, branches: this.branches, state: this.wsApiState, ownsThread: (id) => this.threads.has(id), roots: () => [...(this.opts.workspace ? [this.opts.workspace] : []), ...this.ctxs().roots(), ...this.branchOwners().map((o) => o.path)], contextOf: (root) => [...this.contexts().values()].find((c) => c.dir === root) } ;
  }
  /** Threads and sub-agents with their own worktree, for the branch index. A sub-agent sharing its parent's cwd has none. */
  private branchOwners(): Owner[] {
    // The index asks on every tree(); loadThreads reads the den synchronously, so keep the answer for a moment.
    const at = Date.now();
    if (this.ownersCache && at - this.ownersCache.at < 2_000) return this.ownersCache.v;
    const v = this.buildBranchOwners();
    this.ownersCache = { at, v };
    return v;
  }
  private ownersCache?: { at: number; v: Owner[] };
  private buildBranchOwners(): Owner[] {
    const out: Owner[] = [];
    const saved = this.opts.den ? loadThreads(this.opts.den) : [];
    for (const s of saved) {
      if (!s.workspace?.path) continue;
      const t = this.threads.get(s.id);
      out.push({ path: s.workspace.path, threadId: s.id, kind: "thread", live: !s.closedReason && !s.archived && !t?.summary.closed });
    }
    for (const t of this.threads.values()) {
      if (t.summary.kind !== "subagent") continue;
      const rec = this.subagents?.recordOf(t.summary.id);
      if (rec?.workspace?.path) out.push({ path: rec.workspace.path, threadId: t.summary.id, kind: "subagent", subagentId: rec.name, live: !t.summary.closed });
    }
    return out;
  }

  private dropChangeSets(threadIds: string[]): void {
    for (const id of threadIds) {
      this.changeSets.delete(id);
      void this.changes?.closeThread(id).catch((e) => this.opts.onError?.(e));
    }
  }

  private makeThread(summary: AnyThreadSummary, conv: EngineConversation): ThreadRuntime {
    markConversationThread(conv.id, summary.id);
    // The memory extension finds a thread's focus from its engine conversation through this map (ADR 0036, 0039).
    if (this.opts.den && !summary.id.includes("/sub-")) {
      try { createConvThreadMap({ file: convThreadsFile(this.opts.den) }).record(String(conv.id), summary.id); } catch (e) { this.opts.onError?.(e); }
    }
    const t = new ThreadRuntime(summary, conv, {
      name: this.name,
      den: this.opts.den,
      settleMs: this.settleMs,
      ...(this.opts.stallTimeoutMs !== undefined ? { stallTimeoutMs: this.opts.stallTimeoutMs } : {}),
      closing: () => this.closing,
      emitWolf: (d) => this.emitWolf(d),
      ...(this.activityTap ? { toolStarted: (id: string, name: string, args: unknown) => this.activityTap?.onToolStart(id, name, args), toolEnded: (id: string, name: string, args: unknown, text: string, isError: boolean) => this.activityTap?.onToolEnd(id, name, args, text, isError) } : {}),
      ancestorsOf: (id) => this.relatives(id, "up"),
      descendantsOf: (id) => this.relatives(id, "down"),
      onError: (e) => this.opts.onError?.(e),
      classifierSuperseded: (id) => void this.classifier?.skip(id).catch((e) => this.opts.onError?.(e)),
      ...(this.opts.beforeSubmit ? { beforeTurn: (id: string) => this.opts.beforeSubmit?.(id) } : {}),
      applyTier: (c, tier) => (this.opts.conversations?.setTier ? this.opts.conversations.setTier(c, tier, this.opts.den && summary.kind !== "process" ? loadThreadModel(this.opts.den, summary.id, summary.kind === "home") : null) : Promise.resolve()),
      ...(this.opts.den ? { taskNotice: (cid: string, deadlineMs?: number) => pendingNotices(this.opts.den as string, cid, this.opts.work?.endpoint ? workApiReader(this.opts.work) : undefined, deadlineMs) } : {}),
    });
    this.threads.set(summary.id, t);
    if (this.opts.onTurnEnd) {
      t.observe((ev) => {
        if (ev.type === "turn-end") this.opts.onTurnEnd?.(String(conv.id));
      });
    }
    if (this.classifier && summary.kind !== "process" && !t.isChild) {
      t.observe((ev) => {
        if (ev.type === "turn-end") this.classifyAfterTurn(t).catch((e) => this.opts.onError?.(e));
      });
    }
    this.subagents?.watchShips(t);
    return t;
  }

  /**
   * The extension reads a conversation's auto-ship flag from a file next to its binding (the registry here is wolfd's own
   * copy); written at boot and on every change, so task_done decides per thread, per call.
   */
  private mirrorAutoShip(t: ThreadRuntime): void {
    const den = this.opts.den;
    if (!den || t.isChild || !/^\d+$/.test(t.conv.id)) return;
    try {
      writeThreadAutoShip(den, Number(t.conv.id), t.settings.autoShip);
    } catch (e) {
      this.opts.onError?.(e);
    }
  }

  /** Presence rows for /healthz: the busy threads the tap lists, each with its focus, plus idle threads that have one (capped at the presence limit). */
  private presenceThreads(tap: ActivityTap): PresenceThread[] {
    const den = this.opts.den;
    const focusOf = (id: string): PresenceFocus | undefined => {
      const f = den ? readFocus(den, id) : null;
      return f ? { workspace: f.workspace, itemId: f.itemId ?? null, since: Date.parse(f.since) || 0 } : undefined;
    };
    const rows: PresenceThread[] = tap.presenceThreads().map((r) => ({ ...r, ...(focusOf(r.id) ? { focus: focusOf(r.id)! } : {}) }));
    const seen = new Set(rows.map((r) => r.id));
    for (const id of this.threads.keys()) {
      if (rows.length >= PRESENCE_MAX_THREADS) break;
      const focus = seen.has(id) ? undefined : focusOf(id);
      if (focus) rows.push({ id, focus });
    }
    return rows;
  }

  /** Tell the wolf stream a thread's focus moved (`thread.focus-changed`): the new focus as the wire shows it, or null when cleared. */
  private emitFocusChanged(t: ThreadRuntime, previousItemId: string | null): void {
    const f = this.opts.den ? readFocus(this.opts.den, t.summary.id) : null;
    const focus = f ? { workspace: f.workspace, itemId: f.itemId ?? null, since: Date.parse(f.since) || Date.now() } : null;
    this.emitWolf({ type: "thread.focus-changed", data: { threadId: t.summary.id, focus, previousItemId } });
  }

  /** A thread's model must be a coding chat model the hub lists and this wolf's machine can call. Asks the hub as the wolf; with no hub reachable the pick is refused (502), never stored unchecked. */
  private async assertPickableModel(m: { provider: string; id: string }): Promise<void> {
    const hub = workHub(this.opts.work ?? {}, 5000, this.name);
    if (!hub) throw new HttpError("engine_error", "this wolf has no hub configured, so the model cannot be checked");
    let rows;
    try {
      rows = (await hub.models.list({ query: { wolf: this.name } })).models;
    } catch (e) {
      throw new HttpError("engine_error", `could not check the model with the hub: ${e instanceof Error ? e.message : String(e)}`);
    }
    const row = rows.find((r) => r.provider === m.provider && r.id === m.id);
    if (!row) throw new HttpError("invalid_request", `${m.provider}/${m.id} is not in the model catalog`);
    if (row.kind !== "chat" || !row.codingChat) throw new HttpError("invalid_request", `${m.provider}/${m.id} cannot drive a coding thread`);
    if (row.reachable === undefined) throw new HttpError("invalid_request", `the hub did not say whether ${m.provider}/${m.id} is reachable from this wolf's machine (hub too old to check reachability)`);
    if (row.reachable !== true) throw new HttpError("invalid_request", `${m.provider}/${m.id} is not reachable from this wolf's machine${row.reason ? ` (${row.reason})` : ""}`);
  }

  /** The thread's focus as the wire shows it: both fields null when it focuses nothing. */
  private focusView(t: ThreadRuntime): { workspace: string | null; itemId: string | null } {
    const f = this.opts.den ? readFocus(this.opts.den, t.summary.id) : null;
    return { workspace: f?.workspace ?? null, itemId: f?.itemId ?? null };
  }

  /** The model the thread's turns run on and whether the stored pick was passed over (extra fields beside `model`). */
  private effectiveModelView(t: ThreadRuntime, stored: { provider: string; id: string } | null): { effective?: { provider: string; id: string }; fallback?: boolean } {
    const tier = t.settings.tier;
    const modelId = this.opts.tierModels?.[tier];
    const provider = this.opts.tierProviders?.[tier];
    if (!modelId || !provider) return {};
    const r = effectiveThreadModel({ stored, tier: { provider, modelId } });
    return { effective: { provider: r.model.provider, id: r.model.modelId }, fallback: r.fallback };
  }

  private settingsResponse(t: ThreadRuntime): ThreadSettingsResponse {
    const models = this.opts.tierModels;
    return { ...t.settings, ...(models ? { models } : {}) };
  }

  /** Persist a thread's settings: on its registry entry (feature), else in the home settings file. */
  private persistSettings(t: ThreadRuntime, s: ThreadSettings): void {
    const den = this.opts.den;
    if (!den) return;
    if (t.summary.kind === "home") saveHomeSettings(den, s);
    else if (!setThreadSettings(den, t.summary.id, s, (e) => this.opts.onError?.(e))) throw new HttpError("invalid_request", `thread ${t.summary.id} keeps no settings`);
  }

  /**
   * Read-only history: a closed feature thread keeps its messages, refuses new ones. The one place every close path
   * uses: the first close pushes `thread-updated` (open views archive it at once) and closes its settled sub-agent
   * threads (running ones close as they settle). `announce: false` (startup restore) stays silent. Returns the closed child ids.
   */
  private markClosed(t: ThreadRuntime, reason: string, announce = true): string[] {
    const wasOpen = !t.summary.closed;
    t.summary = { ...t.summary, closed: true, closedReason: reason };
    const den = this.opts.den;
    const saved = den ? loadThreads(den).find((s) => s.id === t.summary.id) : undefined;
    if (den && saved && saved.closedReason !== reason) saveThread(den, { ...saved, closedReason: reason }, (e) => this.opts.onError?.(e));
    if (!announce) return [];
    // A thread already closed (wasOpen false) still re-closes its children, idempotently, and returns their ids.
    if (wasOpen) this.emitWolf({ type: "thread-updated", thread: t.threadSummary() });
    if (wasOpen) void this.classifier?.drop(t.summary.id).catch(() => undefined); // a card pending on a closed thread can no longer be answered: release its stamp hold
    if (wasOpen && den) void memoryActionsFor(den)?.flushThread?.(t.summary.id).catch(() => undefined); // observe what is left
    if (wasOpen) this.emitWolf({ type: "thread.closed", data: { threadId: t.summary.id, reason, ...(t.summary.boundWorkItem ? { itemId: t.summary.boundWorkItem } : {}) } });
    const children = this.subagents?.closeChildrenOf(t.summary.id) ?? [];
    if (wasOpen) this.dropChangeSets([t.summary.id, ...children]);
    return children;
  }

  /** Why a feature thread is closed: the graduation marker the unbind leaves, or the feature's stage in the Work API. Undefined when open or unknown. */
  private async closedReasonOf(workItemId: string, threadId: string): Promise<string | undefined> {
    const den = this.opts.den;
    if (den) {
      const m = readFeatureClosed(den, threadId);
      if (m?.workId === workItemId) return GRADUATED_MESSAGE;
    }
    const r = await fetchWorkItem(workItemId, this.opts.work ?? {});
    if (r.kind === "ok" && (r.item.archived || r.item.graduated)) return GRADUATED_MESSAGE;
    return undefined;
  }

  /** Close the feature threads of these work items (a graduation happened). Returns the thread ids closed. */
  closeFeatureThreads(workItemIds: string[], reason = GRADUATED_MESSAGE): string[] {
    const closed: string[] = [];
    for (const t of this.threads.values()) {
      if (t.summary.kind === "feature" && t.summary.boundWorkItem && workItemIds.includes(t.summary.boundWorkItem)) {
        const children = this.markClosed(t, reason);
        closed.push(t.summary.id, ...children);
      }
    }
    return closed;
  }

  /** Why the feature thread bound to this work item is busy (a turn or live sub-agents), or undefined. The graduation wiring asks it too. */
  threadRunningReason(workItemId: string, exceptConversation?: number): string | undefined {
    const states = [...this.threads.values()]
      .filter((t) => t.summary.kind === "feature" && t.summary.boundWorkItem === workItemId)
      .map((t) => ({
        kind: t.summary.kind,
        boundWorkItem: t.summary.boundWorkItem,
        conversationId: String(t.conv.id),
        running: t.isRunning,
        liveChildren: (this.subagents?.children(t.summary.id) ?? []).filter((c) => c.state === "queued" || c.state === "running" || c.state === "waiting").map((c) => c.title),
      }));
    return runningReasonFor(workItemId, states, exceptConversation);
  }

  private runningCheck: ThreadRunningCheck | undefined;
  private registerRunningCheck(): void {
    if (!this.opts.den || this.runningCheck) return;
    this.runningCheck = (id, except) => this.threadRunningReason(id, except);
    registerThreadRunningCheck(this.opts.den, this.runningCheck);
  }

  private stopPendingRetry: (() => void) | undefined;
  /** Retry stuck work saves on a timer and drop the ones that can never clear (see pending-retry.ts). */
  private startPendingRetry(): void {
    const den = this.opts.den;
    if (!den || this.stopPendingRetry) return;
    const work = this.opts.work ?? {};
    const t = startPendingRetry({
      den,
      readLive: async () => pooledKeys(await readPool(den)),
      isArchived: async (key) => {
        const r = await fetchWorkItem(key, work);
        if (r.kind === "error" || r.kind === "unconfigured") throw new Error("work api unavailable");
        return r.kind === "ok" && r.item.archived === true;
      },
      retry: async () => { const a = memoryActionsFor(den); if (a) await a.consolidate(); },
      isBusy: () => memoryActionsFor(den)?.isBusy() ?? true,
      log: (l) => console.error(`[wolfd] ${l}`),
    });
    this.stopPendingRetry = () => t.stop();
  }

  private stopApprovalWatch: (() => void) | undefined;
  private startApprovalWatch(): void {
    const target = this.opts.hubEvents;
    if (!target || this.stopApprovalWatch) return;
    this.stopApprovalWatch = watchApprovals(target, (r) => this.onApprovedRequest(r), (l) => this.opts.onError?.(new Error(l)), { ...(this.opts.onInstructionsChanged ? { onInstructionsChanged: this.opts.onInstructionsChanged } : {}) });
  }

  /**
   * The hub graduated or archived an item on owner approval: close its feature thread (and those of its archived descendants)
   * and unbind every conversation bound to it, as confirmGraduation does. The thread carries GRADUATED_MESSAGE either way, as
   * closedReasonOf gives archived items. Only graduation tells memory. Reassign requests leave threads alone.
   */
  private async onApprovedRequest(r: ApprovedRequest): Promise<void> {
    if (r.kind !== "graduate" && r.kind !== "archive") return;
    const work = this.opts.work ?? {};
    const rec = await fetchWorkItem(r.itemId, work);
    const domain = r.domain ?? (rec.kind === "ok" ? rec.item.domain : undefined);
    const archived = await this.archivedDescendants(r.itemId, domain);
    if (this.opts.den) {
      const title = rec.kind === "ok" ? rec.item.title ?? r.itemId : r.itemId;
      try { unfocusOnGraduation(this.opts.den, { id: r.itemId, title, archived: [r.itemId, ...archived] }); } catch (e) { this.opts.onError?.(e); }
    }
    // A direct archive (no request: the typed work.archived frame) says so; approved requests keep the graduation text.
    this.closeFeatureThreads([r.itemId, ...archived], r.kind === "archive" && !r.requestId ? ARCHIVED_MESSAGE : GRADUATED_MESSAGE);
    if (r.kind !== "graduate") return;
    try { await this.promoteOnce(r.itemId, archived); } catch (e) { this.opts.onError?.(e); }
  }

  /** The archived descendants of an item (up to three levels), as the Work API lists them. A failed read gives what was found so far. */
  private async archivedDescendants(itemId: string, domain: string | undefined): Promise<string[]> {
    const archived: string[] = [];
    if (!domain) return archived;
    const reader = workApiReader(this.opts.work ?? {});
    let level = [itemId];
    for (let depth = 0; depth < 3 && level.length; depth++) {
      const next: string[] = [];
      for (const id of level) {
        for (const k of await reader.children(domain, id).catch(() => [])) if (k.archived && !archived.includes(k.id)) { archived.push(k.id); next.push(k.id); }
      }
      level = next;
    }
    return archived;
  }

  /**
   * Tell memory a graduation was approved, once per item, however it learned of it: the live event above or the hub's deferred `graduation.promote` command
   * (F9d, decision 0088). The claim is persisted (graduation-promoted.ts), so a replay, a redelivery or a restart never runs the promote pass twice.
   * A failure of the promote is logged, never thrown, and never touches the graduation.
   */
  private async promoteOnce(itemId: string, archivedIn?: string[]): Promise<"started" | "already"> {
    const den = this.opts.den;
    const hook = den ? memoryActionsFor(den)?.onGraduationApproved : undefined;
    // No den or no memory hook yet (a boot race): the promote has not run, so this is an error, not an answer. The hub keeps its marker and retries (decision 0088).
    if (!den || !hook) throw new HttpError("memory_unavailable", "this wolf's memory is not ready to promote yet");
    try {
      this.promoted ??= createPromotedLedger(den);
      if (!(await this.promoted.claim(itemId))) return "already";
    } catch (e) {
      // The claim could not be saved: nothing ran, so keep the hub's marker rather than lose the promote.
      this.opts.onError?.(e);
      throw new HttpError("memory_unavailable", "could not record the promote claim");
    }
    // Both routes promote the same set: the live event passes what it found, the deferred command derives it here.
    const archived = archivedIn ?? (await this.archivedDescendants(itemId, await this.domainOf(itemId)));
    // Fire and forget: a slow promote must not delay the close or the ack, and a failure is logged, never thrown.
    void Promise.resolve().then(() => hook(itemId, archived)).catch((e) => this.opts.onError?.(e));
    return "started";
  }
  private async domainOf(itemId: string): Promise<string | undefined> {
    const rec = await fetchWorkItem(itemId, this.opts.work ?? {});
    return rec.kind === "ok" ? rec.item.domain : undefined;
  }
  private promoted: PromotedLedger | undefined;

  /** Graduation jobs by `<wolf>:<work id>`: preview and confirm run in the background, a second start returns the running job. */
  private readonly graduationJobs = new GraduationJobs();

  /** The wolf's graduation actions, after the checks every graduate route shares. */
  private graduationFor(params: Record<string, string>, validated?: () => void) {
    this.checkWolf(params.name);
    if (!isWorkId(params.id)) throw new HttpError("invalid_request", "malformed work item id");
    validated?.();
    if (!this.opts.work?.endpoint) throw new HttpError("memory_unavailable", "no Work API configured on this wolf (WORK_ENDPOINT / WORK_TOKEN)");
    const actions = this.opts.den ? graduationActionsFor(this.opts.den) : undefined;
    if (!actions) throw new HttpError("memory_unavailable", "this wolf cannot graduate work (the tasks extension is not loaded)");
    return actions;
  }

  /** An error of a graduation step as the protocol code and message the job reports: the extension's refusals keep their code. */
  private graduationFailure(e: unknown): { code: ErrorCode; message: string } {
    if (e instanceof HttpError) return { code: e.code, message: e.message };
    const code = (e as { name?: string; code?: string } | undefined)?.name === "GraduationError" ? (e as { code: string }).code : undefined;
    const message = e instanceof Error ? e.message : String(e);
    if (code === "not_ready") return { code: "not_ready", message };
    if (code === "preview_stale") return { code: "preview_stale", message };
    if (code === "thread_running") return { code: "thread_running", message };
    if (code === "unavailable") return { code: "memory_unavailable", message };
    return { code: "engine_error", message };
  }

  private readonly closeChecks = new Map<string, number>();

  /** Refuse a send on a closed feature thread (409 thread_closed); a still-open one is re-checked against the feature's stage at most every 10 s. */
  private async assertOpen(t: ThreadRuntime): Promise<void> {
    if (t.summary.kind !== "feature") return;
    if (!t.summary.closed && Date.now() - (this.closeChecks.get(t.summary.id) ?? 0) > 10_000) {
      this.closeChecks.set(t.summary.id, Date.now());
      const saved = this.opts.den ? loadThreads(this.opts.den).find((s) => s.id === t.summary.id) : undefined;
      const reason = await this.closedReasonOf(t.summary.boundWorkItem ?? "", t.summary.id);
      if (reason) this.markClosed(t, reason);
    }
    if (t.summary.closed) throw new HttpError("thread_closed", t.summary.closedReason ?? GRADUATED_MESSAGE);
  }

  /** Open (or return) the feature thread for a work item: an ownerless conversation bound to the feature. */
  private openFeatureThread(workItemId: string): Promise<{ summary: AnyThreadSummary; created: boolean }> {
    const pending = this.opening.get(workItemId);
    // A waiter did not create the thread: only the call that ran the opener may discard it, and only that call answers 201.
    if (pending) return pending.then((r) => ({ ...r, created: false }));
    const p = (async () => {
      const id = featureThreadId(this.name, workItemId);
      const have = this.threads.get(id);
      if (have) return { summary: await this.withWorkspace(have.threadSummary()), created: false };
      const host = this.opts.conversations;
      if (!host || !this.opts.den) throw new HttpError("invalid_request", "this wolf cannot host feature threads");
      if (!isWorkId(workItemId)) throw new HttpError("invalid_request", "malformed work item id");
      const info = await featureInfo(workItemId, this.opts.work ?? {});
      const den = this.opts.den;
      const onError = (e: unknown) => this.opts.onError?.(e);
      const conv = await host.create();
      const summary: AnyThreadSummary = { id, wolf: this.name, kind: "feature", title: info.title, boundWorkItem: workItemId };
      // Registry first: a crash after this leaves a thread wolfd re-attaches, never a focus nobody owns.
      saveThread(den, { id, conversationId: conv.id, kind: "feature", workItemId, title: info.title }, onError);
      let t: ThreadRuntime | undefined;
      try {
        focusFeature(den, id, { workId: workItemId, domain: info.domain });
        t = this.makeThread(summary, conv);
        await t.attach();
      } catch (e) {
        this.threads.delete(id);
        await t?.close().catch(() => {});
        try { unfocusThread(den, id); } catch { /* best effort */ }
        try { removeThread(den, id, onError); } catch { /* best effort */ }
        throw e;
      }
      this.emitWolf({ type: "thread-status", threadId: id, status: t.status() });
      return { summary: await this.withWorkspace(t.threadSummary()), created: true };
    })().finally(() => this.opening.delete(workItemId));
    this.opening.set(workItemId, p);
    return p;
  }

  /**
   * A handoff to a feature thread (opened or reused by openFeatureThread, which is not held while this runs): first its own feature
   * worktree (created once, reused after), then the opener (the first one stays), then the brief submitted with whenBusy "steer":
   * an idle thread starts a turn, a mid-turn one has the brief steered into the running turn. submit returns when the turn has
   * started (or the steer was accepted), not when it ends. A failure before the brief leaves nothing half-open: a thread this
   * call created is discarded, so a retry starts clean.
   */
  private async handoff(open: { summary: AnyThreadSummary; created: boolean }, h: { firstPrompt?: string | undefined; openerThreadId?: string | undefined }): Promise<AnyThreadSummary> {
    const id = open.summary.id;
    const t = this.checkThread(id);
    await this.assertOpen(t);
    let moved: Workspace | undefined;
    let notice: string | undefined;
    try {
      ({ moved, notice } = await this.prepareHandoff(t, h));
    } catch (e) {
      if (open.created) {
        this.threads.delete(id);
        await t.close().catch(() => {});
        const den = this.opts.den;
        if (den) {
          try { unfocusThread(den, id); } catch { /* best effort */ }
          try { removeThread(den, id, (err) => this.opts.onError?.(err)); } catch { /* best effort */ }
        }
        this.closeChecks.delete(id);
        // Same event as removeThread: the console already showed the thread when it was opened.
        this.emitWolf({ type: "thread-updated", thread: { ...t.threadSummary(), closed: true } });
      }
      throw e instanceof HttpError ? e : new HttpError("engine_error", `could not prepare the feature worktree: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (h.firstPrompt) {
      // An existing thread that just moved into its worktree has to be told: its prompt still names the old cwd.
      const note = moved && !open.created ? cwdMoveNote(moved) : "";
      await t.submit(note + h.firstPrompt, "steer", []);
    }
    this.emitWolf({ type: "thread-updated", thread: t.threadSummary() });
    const summary = await this.withWorkspace(t.threadSummary());
    return h.firstPrompt ? { ...summary, handoff: { accepted: true, ...(notice ? { notice } : {}) } } : summary;
  }

  /** Append a progress note to a work item through the Work API; false when it could not be written. */
  private async noteOnFeature(workId: string, note: string): Promise<boolean> {
    const hub = workHub(this.opts.work ?? {}, 3000, this.name);
    if (!hub) return false;
    try {
      // A note is a Record line of kind change (02 section 3), appended under the wolf's Bearer token.
      const line = { at: new Date().toISOString(), src: this.name, kind: "change" as const, text: note.replace(/\s+/g, " ").trim().slice(0, 240), ids: [`note-${randomUUID()}`] };
      await hub.work.appendRecord({ path: { id: workId }, body: { lines: [line] } });
      return true;
    } catch {
      return false;
    }
  }

  /** Move a thread's focus (PUT focus and the switch card's Yes): writes it, then announces `thread-updated` and `thread.focus-changed`. */
  private async moveFocus(t: ThreadRuntime, body: { workspace?: string; itemId?: string }): Promise<void> {
    const den = this.opts.den;
    if (!den) throw new HttpError("memory_unavailable", "this wolf has no den to keep a focus in");
    const prevItem = readFocus(den, t.summary.id)?.itemId ?? null;
    await memoryActionsFor(den)?.stampThread?.(t.summary.id).catch(() => undefined); // entries written so far keep the old focus
    await focusThread({
      den,
      work: this.opts.work ?? {},
      threadId: t.summary.id,
      ...(t.summary.kind === "feature" && t.summary.boundWorkItem ? { threadFeature: t.summary.boundWorkItem } : {}),
      ...(body.workspace !== undefined ? { workspace: body.workspace } : {}),
      ...(body.itemId !== undefined ? { itemId: body.itemId } : {}),
    });
    this.emitWolf({ type: "thread-updated", thread: t.threadSummary() });
    this.emitFocusChanged(t, prevItem);
  }

  /** Create a task through the Work API (the mid-build card's Add and File). A target that is a work id is the parent; "inbox" leaves it to the hub. */
  private async createWorkItem(item: { title: string; body?: string; parent?: string; target?: string }, ctx?: { threadId: string; workspace: string }): Promise<{ id: string }> {
    const hub = workHub(this.opts.work ?? {}, 5000, this.name);
    if (!hub) throw new HttpError("memory_unavailable", "this wolf has no Work API configured");
    const partOf = item.parent ?? (item.target && isWorkId(item.target) ? item.target : undefined);
    const r = (await hub.work.create({ body: { kind: "task", domain: this.contexts().get(ctx?.workspace ?? "")?.domain ?? ctx?.workspace ?? "", title: item.title, assignee: this.name, ...(partOf ? { partOf } : {}) } })) as { id?: string; item?: { id?: string } };
    const id = r.id ?? r.item?.id;
    if (!id) throw new HttpError("engine_error", "the Work API created no item");
    if (item.body) await hub.work.update({ path: { id }, body: { body: item.body } }).catch(() => undefined);
    return { id };
  }

  /** The focus classifier with wolfd's seams: the fast model, focus writes, notes and the detour (04-thread.md section 5). */
  private buildClassifier(den: string): FocusClassifier {
    return new FocusClassifier({
      den,
      work: { createItem: (item, ctx) => this.createWorkItem(item, ctx) },
      // A focus on a finished item is stale: the classifier clears it; an unreachable Work API raises nothing.
      itemState: async (id) => {
        const r = await fetchWorkItem(id, this.opts.work ?? {});
        if (r.kind === "not_found") return { state: "done" };
        if (r.kind !== "ok") return { state: "unknown" };
        const it = r.item as { archived?: boolean; graduated?: boolean; stage?: string; title?: string };
        return it.archived || it.graduated || it.stage === "shipped" || it.stage === "live" || it.stage === "cancelled" ? { state: "done", ...(it.title ? { title: it.title } : {}) } : { state: "live" };
      },
      ...(this.opts.classifierModel ? { model: this.opts.classifierModel } : {}),
      holdStamps: async (threadId, on) => void (await memoryActionsFor(den)?.holdStamps?.(threadId, on).catch(() => undefined)),
      switchFocus: async (threadId, itemId) => {
        const t = this.threads.get(threadId);
        if (t) await this.moveFocus(t, { itemId });
      },
      fileNote: (itemId, text) => this.noteOnFeature(itemId, text),
      // Detour: the item is created under the feature (the thread's bind rule still holds) and the thread is told to work it
      // now; its focus does not change (ADR 0038).
      detour: async (threadId, proposal) => {
        const t = this.threads.get(threadId);
        const f = readFocus(den, threadId);
        if (!t || !f) return;
        const { id } = await this.createWorkItem({ title: proposal.title, ...(proposal.body ? { body: proposal.body } : {}), ...(f.featureId ?? f.itemId ? { parent: (f.featureId ?? f.itemId) as string } : {}) }, { threadId, workspace: f.workspace });
        await t.submit(`Detour: the owner asked for "${proposal.title}", filed as ${id} under the feature. Work it now, then return to your focus.`, "followUp", [], { internal: true });
      },
    });
  }

  /** A turn of a thread ended: the classifier may raise a card. */
  private async classifyAfterTurn(t: ThreadRuntime): Promise<void> {
    const r = await this.classifier?.turnEnd(t.summary.id);
    if (r?.kind !== "card") return;
    const callId = `classifier-${++this.classifierSeq}`;
    if (!this.classifier?.slots.has(t.summary.id)) return; // an owner message skipped the slot while the verdict was in flight: no card
    try {
      t.raiseClassifierCard(callId, r.card);
    } catch (e) {
      await this.classifier?.skip(t.summary.id); // the slot was taken by the verdict: free it, or no card is ever raised again
      throw e;
    }
  }

  /** The owner answered (or, without `answers`, skipped) a classifier card. */
  private async answerClassifierCard(t: ThreadRuntime, callId: string, answers: CardAnswers | undefined, tool?: string): Promise<SubmitAck> {
    const pending = t.cards.pendingAll().find((p) => p.callId === callId);
    if (!pending || !this.classifier) throw new HttpError("not_found", `card ${callId}`);
    if (tool !== undefined && tool !== pending.card.tool) throw new HttpError("invalid_request", `card ${callId} was raised by "${pending.card.tool}", not "${tool}"; the card is still pending`);
    if (answers) {
      const bad = validateAnswers(pending.card, answers);
      if (bad) throw new HttpError("invalid_request", bad);
    }
    t.claimClassifierCard(callId);
    try {
      if (answers) await this.classifier.settle(t.summary.id, pending.card.tool, dropHiddenAnswers(pending.card, answers));
      else await this.classifier.skip(t.summary.id);
    } catch (e) {
      t.releaseClassifierCard(callId);
      if (e instanceof HttpError) throw e;
      throw new HttpError("engine_error", e instanceof Error ? e.message : "the card could not be settled");
    }
    t.closeClassifierCard(callId, answers ? "answered" : "skipped");
    return { messageId: `card-${callId}`, disposition: "queued" };
  }

  /**
   * The last task of a feature shipped from its own thread: a visible turn tells the thread to push, open the PR (never merge),
   * get one review, note the PR and report home. Any other thread (home, another feature) is left alone.
   */
  private async endOfFeature(t: ThreadRuntime, featureId: string): Promise<void> {
    if (t.summary.kind !== "feature" || t.summary.boundWorkItem !== featureId || t.summary.closed) return;
    const den = this.opts.den;
    const onError = (e: unknown) => this.opts.onError?.(e);
    // Once per feature: a second ship, a retry or a restart finds the flag (or a PR url already in the notes) and stops.
    const rec = await readWorkRecord(featureId, this.opts.work ?? {});
    if (rec.kind === "ok" && prUrlOf(rec.value.log)) return;
    if (den && !claimEndOfFeature(den, t.summary.id, onError)) return;
    const where = await this.locate(t);
    const base = this.baseRefOf(t.summary.id).baseRef ?? where?.base;
    const branch = (await this.workspaceOf(t))?.branch;
    if (!base || !branch) {
      const what = !branch ? "its own branch" : "the base branch";
      onError(new Error(`end of feature ${featureId}: ${what} of thread ${t.summary.id} could not be found; no pull request was started`));
      if (den) releaseEndOfFeature(den, t.summary.id, onError);
      await t.submit(`Every task of ${featureId} has shipped, but wolfd could not find ${what} for this thread, so it did not start the pull request. Call report_home to say so; the owner will open it.`, "steer", []);
      return;
    }
    try {
      await t.submit(endOfFeatureText(featureId, base, branch), "steer", []);
    } catch (e) {
      if (den) releaseEndOfFeature(den, t.summary.id, onError);
      throw e;
    }
  }

  /** The `branch-base:` ref a feature thread was cut from, when it was. */
  private baseRefOf(threadId: string, saved?: SavedThread[]): { baseRef?: string } {
    const rows = saved ?? (this.opts.den ? loadThreads(this.opts.den) : []);
    const ref = rows.find((s) => s.id === threadId)?.baseRef;
    return ref ? { baseRef: ref } : {};
  }

  /** The `branch-base:` ref of a feature (its own document, else its initiative's); undefined when absent or the Work API cannot be read (today's behaviour: cut from the home branch). */
  private async branchBaseOf(workId: string | undefined): Promise<{ ref?: string; notice?: string }> {
    const r = await this.directiveOf(workId, BRANCH_BASE_KEY);
    if (r.problem === undefined) return r.value ? { ref: r.value } : {};
    this.opts.onError?.(new Error(`branch-base of ${workId} not read: ${r.problem}`));
    return { notice: `branch-base not read: ${r.problem}; using home branch` };
  }

  /** A directive line of a feature (its own document, else its initiative's). `problem` is set when the Work API failed (an unconfigured API or a missing item is just "absent"). */
  private async directiveOf(workId: string | undefined, key: string): Promise<{ value?: string; problem?: string }> {
    if (!workId) return {};
    const work = this.opts.work ?? {};
    const own = await fetchWorkItem(workId, work);
    if (own.kind === "error") return { problem: own.message };
    if (own.kind !== "ok") return {};
    const direct = readDirective(own.body, key);
    if (direct || !own.item.partOf) return direct ? { value: direct } : {};
    const parent = await fetchWorkItem(own.item.partOf, work);
    if (parent.kind === "error") return { problem: parent.message };
    const v = parent.kind === "ok" ? readDirective(parent.body, key) : undefined;
    return v ? { value: v } : {};
  }

  /**
   * `autoship: tasks` in the feature's document turns the thread's own auto-ship setting on, once, when the thread is first
   * handed off. The extension reads that setting per thread (mirrorAutoShip), so no other thread is affected and the owner
   * can still flip it in the composer. No line = the setting stays as it is (confirm card).
   */
  private async autoshipOf(workId: string | undefined): Promise<{ on: boolean; problem?: string }> {
    const r = await this.directiveOf(workId, AUTOSHIP_KEY);
    return { on: r.value?.toLowerCase() === "tasks", ...(r.problem ? { problem: r.problem } : {}) };
  }

  private async applyAutoshipDirective(t: ThreadRuntime, workId: string | undefined): Promise<void> {
    if (t.settings.autoShip || !(await this.autoshipOf(workId)).on) return;
    const next: ThreadSettings = { ...t.settings, autoShip: true };
    this.persistSettings(t, next);
    await t.applySettings(next);
    this.mirrorAutoShip(t);
    this.emitWolf({ type: "thread-updated", thread: t.threadSummary() });
  }

  /**
   * The worktree, then the opener. Only a real handoff (one with a brief) moves the thread into a worktree; an opener alone is
   * just recorded. Returns the workspace when this call created it (the thread's cwd moved). If the opener cannot be recorded
   * after the worktree was made, the worktree, its branch and the saved workspace are removed again so a retry starts clean.
   */
  private async prepareHandoff(t: ThreadRuntime, h: { firstPrompt?: string | undefined; openerThreadId?: string | undefined }): Promise<{ moved: Workspace | undefined; notice?: string }> {
    const den = this.opts.den;
    const onError = (e: unknown) => this.opts.onError?.(e);
    const id = t.summary.id;
    const lookup = () => (den ? loadThreads(den, onError).find((s) => s.id === id) : undefined);
    if (!lookup()) throw new HttpError("engine_error", `thread ${id} is not in the thread registry`); // nothing is created before this check
    const base = h.firstPrompt && !lookup()?.workspace ? await this.branchBaseOf(lookup()?.workItemId) : {};
    const made = h.firstPrompt ? await this.subagents?.ensureFeatureThreadWorkspace(id, base.ref) : undefined;
    if (made?.created) this.ctxCache?.invalidate();
    if (made?.created) await this.applyAutoshipDirective(t, lookup()?.workItemId).catch((e) => onError(e));
    try {
      if (h.openerThreadId && !t.summary.openerThreadId) {
        await this.opts.beforeOpenerSave?.(id);
        const saved = lookup(); // re-read: the worktree step rewrote the record
        if (!saved || !den) throw new HttpError("engine_error", `thread ${id} vanished from the thread registry`);
        saveThread(den, { ...saved, openerThreadId: h.openerThreadId }, onError);
        t.summary.openerThreadId = h.openerThreadId;
      }
    } catch (e) {
      if (made?.created) { await this.subagents?.undoFeatureThreadWorkspace(id, made.ws); this.ctxCache?.invalidate(); }
      throw e;
    }
    return { moved: made?.created ? made.ws : undefined, ...(base.notice ? { notice: base.notice } : {}) };
  }

  // ---- header git tree ----
  /** Where a thread works (its cwd) and the branch that cwd's branch was cut from. */
  private async locate(t: ThreadRuntime): Promise<{ dir: string; base?: string } | undefined> {
    if (t.summary.kind === "subagent") {
      const rec = this.subagents?.recordOf(t.summary.id);
      if (!rec) return undefined;
      const parent = this.threads.get(rec.parentThreadId);
      // A worktree child was cut from its parent's branch; a child sharing the cwd has no base of its own.
      const base = rec.workspace && parent ? (await this.workspaceOf(parent))?.branch : undefined;
      return { dir: rec.workspace?.path ?? rec.cwd, ...(base ? { base } : {}) };
    }
    if (t.summary.kind === "feature") {
      const saved = this.opts.den ? loadThreads(this.opts.den).find((s) => s.id === t.summary.id) : undefined;
      if (saved?.workspace) {
        const base = saved.workspaceBase ?? (await this.gitInfo.mainBranch(saved.workspace.repo.mainDir));
        return { dir: saved.workspace.path, ...(base ? { base } : {}) };
      }
    }
    return this.opts.workspace ? { dir: this.opts.workspace } : undefined;
  }

  /** "Another thread (…) is working in this folder." when other threads are mid-turn in this thread's cwd, else "". */
  private async parallelFolderNotice(t: ThreadRuntime): Promise<string> {
    const at = await Promise.all([...this.threads.values()].map(async (o) => ({ id: o.summary.id, cwd: (await this.locate(o))?.dir ?? "", busy: o.status() === "busy" })));
    const me = (await this.locate(t))?.dir;
    return me ? parallelFolderNotice(activeThreadsByCwd(at, t.summary.id, me)) : "";
  }

  private async workspaceOf(t: ThreadRuntime): Promise<ThreadWorkspace | undefined> {
    if (this.opts.capabilities?.status === false) return undefined;
    const at = await this.locate(t);
    return at ? this.gitInfo.workspaceOf(at.dir, at.base) : undefined;
  }

  private async withWorkspace<S extends AnyThreadSummary>(summary: S): Promise<S> {
    const t = this.threads.get(summary.id);
    const workspace = t ? await this.workspaceOf(t).catch(() => undefined) : undefined;
    const base = workspace ? ({ ...summary, workspace } as S) : summary;
    const home = (summary as { kind?: string }).kind === "home";
    const key = `${summary.id}|${workspace?.path ?? ""}`;
    const workspaceName = this.wsNameCache.resolve(key, this.contexts(), { home, ...(workspace?.path ? { path: workspace.path } : {}), mainDir: () => (this.opts.den ? loadThreads(this.opts.den).find((x) => x.id === summary.id)?.workspace?.repo?.mainDir : undefined) }, this.defaultContext()?.name);
    return workspaceName ? ({ ...base, workspaceName } as S) : base;
  }
  // ---- /header git tree ----

  // ------------------------------------------------------------- http

  /**
   * The prompt routes (listPrompts, getPrompt, putPrompt, resetPrompt): this wolf's prompt registry. PUT/DELETE require `If-Match: <etag>`
   * (missing: 400 `invalid_request`; a stale one is 409 `conflict`); only wolf-editable prompts are writable (403 `forbidden`); text over the cap is 413 `too_large`.
   */
  private async handlePrompt(req: IncomingMessage, res: ServerResponse, name: string, id: string | undefined): Promise<void> {
    this.checkWolf(name);
    const home = this.opts.wolfHome;
    if (!home) throw new HttpError("not_found", "this wolf has no home dir for prompt overrides");
    const view = (defId: string) => {
      const def = promptDef(defId)!;
      const ws = this.opts.workspace;
      // A project file (`<workspace>/.pi/agents|standards/<name>.md`) outranks the wolf's edit: the page says so.
      const projectOverride = def.store === "prompts" ? undefined : !!ws && existsSync(join(ws, ".pi", def.store, `${def.name}.md`));
      // An inline wolf.yaml `identity:` outranks agent/AGENTS.md: the card says the edited file is not the one in use.
      const inline = defId === "identity" && this.opts.identityFile && resolve(this.opts.identityFile) !== resolve(overridePath(home, "identity")) ? this.opts.identityFile : undefined;
      return { ...def, ...resolvePrompt(defId, home), ...(def.store === "identity" ? {} : { defaultText: resolvePrompt(defId).text }), kind: "editable" as const, scope: "wolf" as const, ...(MEMORY_PROMPT_CONTRACTS[defId] ? { contract: MEMORY_PROMPT_CONTRACTS[defId] } : {}), ...(projectOverride === undefined ? {} : { projectOverride }), ...(inline ? { inlineIdentity: inline } : {}), ...(defId === "identity" ? { hasOriginal: hasOriginalIdentity(home) } : {}) };
    };
    const readOnly = readOnlyCatalog({ blocks: this.opts.promptBlocks ?? [], tools: this.opts.toolInfos ?? [] }).map((e) => ({
      id: e.id,
      group: e.group,
      label: e.label,
      editable: false as const,
      text: e.text,
      source: "default" as const,
      etag: promptEtag(e.text),
      kind: e.kind,
      file: e.file,
      user: e.user,
      scope: e.scope,
      ...(e.contract ? { contract: e.contract } : {}),
      placeholders: e.placeholders,
      ...(e.shape ? { shape: e.shape } : {}),
      ...(e.partOf ? { partOf: e.partOf } : {}),
      ...(e.position ? { position: e.position } : {}),
      ...(e.sentWhen ? { sentWhen: e.sentWhen } : {}),
      ...(e.parts ? { parts: e.parts } : {}),
      ...(e.placeholderNotes ? { placeholderNotes: e.placeholderNotes } : {}),
    }));
    if (id === undefined) return this.json(res, 200, { prompts: [...PROMPTS.map((p) => view(p.id)), ...readOnly] });
    const ro = readOnly.find((p) => p.id === id);
    if (ro) {
      if (req.method === "GET") return this.json(res, 200, ro);
      throw new HttpError("forbidden", `prompt "${id}" is not editable per wolf`);
    }
    if (!promptDef(id)) throw new HttpError("not_found", `unknown prompt "${id}"`);
    if (req.method === "GET") return this.json(res, 200, view(id));
    const ifMatch = typeof req.headers["if-match"] === "string" ? req.headers["if-match"].replace(/^"|"$/g, "") : undefined;
    if (ifMatch === undefined) throw new HttpError("invalid_request", "If-Match is required: send the etag of the prompt you loaded");
    try {
      if (req.method === "DELETE") resetPromptOverride(home, id, ifMatch);
      else {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const c of req) {
          size += (c as Buffer).length;
          // JSON escaping can inflate the text, so allow the cap times six plus slack; the exact cap is checked on the decoded text.
          if (size > PROMPT_MAX_BYTES * 6 + 1024) throw new HttpError("too_large", `prompt text is over ${PROMPT_MAX_BYTES} bytes`, size);
          chunks.push(c as Buffer);
        }
        let body: unknown;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          body = undefined;
        }
        const text = (body as { text?: unknown } | undefined)?.text;
        if (typeof text !== "string") throw new HttpError("invalid_request", "body must be {text: string}");
        writePromptOverride(home, id, text, ifMatch);
      }
      return this.json(res, 200, view(id));
    } catch (e) {
      if (e instanceof PromptWriteError && e.code === "placeholder") throw new HttpError("invalid_request", e.message, undefined, { kind: "placeholder", missing: e.placeholders?.missing ?? [], unknown: e.placeholders?.unknown ?? [] });
      if (e instanceof PromptWriteError) throw new HttpError({ unknown: "not_found", not_editable: "forbidden", too_large: "too_large", stale: "precondition_failed", invalid: "invalid_request", placeholder: "invalid_request" }[e.code] as ErrorCode, e.message);
      throw e;
    }
  }

  private settingsStore?: WolfSettingsStore;
  /** The settings routes (getWolfSettings, putWolfSettings, revealWolfSetting, restartWolf). Secrets only leave through reveal. */
  private async handleSettings(req: IncomingMessage, res: ServerResponse, kind: "get" | "put" | "reveal" | "restart", name: string): Promise<void> {
    this.checkWolf(name);
    if (!this.opts.configFile) throw new HttpError("not_found", "this wolf has no wolf.yaml to configure");
    const store = (this.settingsStore ??= new WolfSettingsStore(this.opts.configFile, this.opts.env, this.opts.wolfHome));
    const wait = () => {
      const min = this.opts.restartMinUptimeMs ?? 60_000;
      const up = this.opts.uptimeMs ? this.opts.uptimeMs() : process.uptime() * 1000;
      return Math.max(0, Math.ceil((min - up) / 1000));
    };
    const view = () => ({ ...store.view((this.opts.tierModels ?? {}) as Record<string, string>, !!this.opts.restart, wait(), this.name, this.opts.tierProviders as Record<string, string> | undefined), ...(this.subagents ? { subagentCaps: this.subagents.caps() } : {}) });
    try {
      if (kind === "get") return this.json(res, 200, view());
      if (kind === "restart") {
        if (!this.opts.restart) throw new HttpError("conflict", "nothing supervises this wolfd, so it would not come back; restart it from its supervisor");
        const retry = wait();
        if (retry > 0) throw new HttpError("rate_limited", `this wolfd started less than a minute ago; restart again in ${retry}s`, undefined, { retryAfterSeconds: retry });
        const restart = this.opts.restart;
        this.json(res, 200, { restarting: true });
        res.once("finish", () => setTimeout(restart, 20));
        return;
      }
      const raw = await readJson(req);
      if (kind === "reveal") {
        const body = RevealBodySchema.safeParse(raw);
        if (!body.success) throw new HttpError("invalid_request", "body must be {source: env|config, name}");
        return this.json(res, 200, { name: body.data.name, value: store.reveal(body.data.source, body.data.name) });
      }
      const body = PutWolfSettingsBodySchema.safeParse(raw);
      if (!body.success) throw new HttpError("invalid_request", "body must be {set: {<dotted key>: value|null}}");
      const ifMatch = typeof req.headers["if-match"] === "string" ? req.headers["if-match"].replace(/^"|"$/g, "") : undefined;
      store.write(body.data.set, ifMatch);
      return this.json(res, 200, view());
    } catch (e) {
      if (e instanceof SettingsError) throw new HttpError(e.code, e.message);
      throw e;
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://wolfd");
    res.setHeader(PROTOCOL_VERSION_HEADER, String(PROTOCOL_VERSION));
    if (url.pathname === "/healthz" && req.method === "GET") return this.json(res, 200, { ...baseHealth("wolfd", (this.lag ??= createLagMonitor()), WOLFD_VERSION), wolf: this.name, postStartRejections: postStartRejectionCount(), ...(this.activityTap ? { threads: this.presenceThreads(this.activityTap) } : {}) }); // no auth, in-memory only
    const m = matchWolfdRoute(req.method ?? "GET", url.pathname); // V1_ROUTES through wolfd's name table (route-names.ts)
    if (m === undefined) throw new HttpError("not_found", `no route ${url.pathname}`);
    if (m === "method") throw new HttpError("invalid_request", `method ${req.method} not allowed`);

    const v = req.headers[PROTOCOL_VERSION_HEADER.toLowerCase()];
    if (typeof v === "string") {
      if (!/^\d+$/.test(v.trim())) throw new HttpError("invalid_request", `bad ${PROTOCOL_VERSION_HEADER}`);
      if (Number(v) !== PROTOCOL_VERSION) {
        throw new HttpError("version_mismatch", `server speaks protocol ${PROTOCOL_VERSION}, client sent ${v}`);
      }
    }

    const { params } = m;
    switch (m.name) {
      case "getWolfSettings":
        return this.handleSettings(req, res, "get", params.name);
      case "putWolfSettings":
        return this.handleSettings(req, res, "put", params.name);
      case "revealWolfSetting":
        return this.handleSettings(req, res, "reveal", params.name);
      case "restartWolf":
        return this.handleSettings(req, res, "restart", params.name);
      case "listSystemMaps":
        this.checkWolf(params.name);
        return this.json(res, 200, { maps: CORE_SYSTEM_MAPS });
      case "listPrompts":
        return this.handlePrompt(req, res, params.name, undefined);
      case "getPrompt":
      case "putPrompt":
      case "resetPrompt":
        return this.handlePrompt(req, res, params.name, params.id);
      case "listWolves":
        {
          // The v1 page (rows carry `state`); `wolves` stays for the probes that read it (workerd proxy and supervisor, socket checks).
          const s = this.wolfSummary();
          return this.json(res, 200, { items: [{ ...s, state: s.status }], next: null, wolves: [s] });
        }
      case "listThreads":
        this.checkWolf(url.searchParams.get("wolf") ?? this.name);
        {
          // The sidebar draws parents and running subagents only; settled subagents (done/failed/stopped) are most of a long-lived
          // wolf's threads, so they come only with `?all=1`, and without the per-thread workspace lookup.
          const all = url.searchParams.get("all") === "1";
          const summaries = [...this.threads.values()].map((t) => t.threadSummary());
          const settledChild = (s: AnyThreadSummary) => s.kind === "subagent" && (s.state === "done" || s.state === "failed" || s.state === "stopped");
          const visible = url.searchParams.get("archived") === "1" ? summaries : summaries.filter((s) => !s.archived);
          const listed = all ? visible : visible.filter((s) => !settledChild(s));
          return this.json(res, 200, { items: await Promise.all(listed.map((s) => (settledChild(s) ? s : this.withWorkspace(s)))), next: null });
        }
      case "listCards":
        this.checkWolf(params.name);
        return this.json(res, 200, { cards: [...this.threads.values()].flatMap((t) => t.cards.pendingAll()) });
      case "answerCard": {
        const t = this.checkThread(params.id);
        await this.assertOpen(t);
        const body = AnswerCardBodySchema.safeParse(await readJson(req));
        if (!body.success) throw new HttpError("invalid_request", "body must be {answers: {<fieldId>: {value, other?}}, tool?}");
        if (t.isClassifierCard(params.callId)) return this.json(res, 200, await this.answerClassifierCard(t, params.callId, body.data.answers, body.data.tool));
        return this.json(res, 200, await t.answerCard(params.callId, body.data.answers, body.data.tool));
      }
      case "getCard": {
        const card = this.checkThread(params.id).cards.get(params.callId);
        if (!card) throw new HttpError("not_found", `no pending card ${params.callId.slice(0, 64)}`);
        return this.json(res, 200, card);
      }
      case "saveCardPage": {
        const t = this.checkThread(params.id);
        await this.assertOpen(t);
        const body = SaveCardPageBodySchema.safeParse(await readJson(req));
        if (!body.success) throw new HttpError("invalid_request", "body must be {answers, goto?, stepsKey?}");
        t.saveCardPage(params.callId, Number(params.page), body.data);
        return this.json(res, 200, { accepted: true });
      }
      case "putCardNote": {
        const t = this.checkThread(params.id);
        await this.assertOpen(t);
        const body = CardNoteBodySchema.safeParse(await readJson(req));
        if (!body.success) throw new HttpError("invalid_request", "body must be {text?, attachments?: string[]}");
        t.putCardNote(params.callId, body.data);
        return this.json(res, 200, { accepted: true });
      }
      case "submitCard": {
        const t = this.checkThread(params.id);
        await this.assertOpen(t);
        const body = SubmitCardBodySchema.safeParse(await readJson(req));
        if (!body.success) throw new HttpError("invalid_request", "body must be {answers?, note?: {text?, attachments?}, stepsKey?, tool?}");
        return this.json(res, 200, await t.submitCard(params.callId, body.data));
      }
      case "bindCardText": {
        const t = this.checkThread(params.id);
        await this.assertOpen(t);
        const body = BindCardTextBodySchema.safeParse(await readJson(req));
        if (!body.success) throw new HttpError("invalid_request", "body must be {text?, attachments?: string[]} with at least one non-blank");
        t.bindCardText(params.callId, params.qid, body.data.text ?? "", body.data.attachments, body.data.others ? { picked: body.data.picked ?? [], others: body.data.others } : undefined, body.data.stepsKey);
        return this.json(res, 200, { accepted: true });
      }
      case "skipCard": {
        const t = this.checkThread(params.id);
        if (t.isClassifierCard(params.callId)) return this.json(res, 200, await this.answerClassifierCard(t, params.callId, undefined));
        return this.json(res, 200, await t.skipCard(params.callId));
      }
      case "createThread": {
        // The v1 body names the wolf; the `wolf` query is the older form.
        const raw = await readJson(req);
        this.checkWolf(wolfOfCreate(raw, url) ?? this.name);
        const body = CreateThreadBodySchema.safeParse(raw);
        if (!body.success) throw new HttpError("invalid_request", 'body must be {kind:"home"} or {kind:"feature", workItemId, firstPrompt?, openerThreadId?}');
        if (body.data.kind === "feature") {
          const { firstPrompt, openerThreadId } = body.data;
          const r = await this.openFeatureThread(body.data.workItemId);
          const summary = firstPrompt || openerThreadId ? await this.handoff(r, { firstPrompt, openerThreadId }) : r.summary;
          return this.json(res, r.created ? 201 : 200, summary);
        }
        // The home thread is the engine root conversation: it always exists once the process is up.
        const status = this.homeCreated ? 200 : 201;
        this.homeCreated = true;
        return this.json(res, status, await this.withWorkspace(this.home.threadSummary()));
      }
      case "getThreadSettings":
        return this.json(res, 200, this.settingsResponse(this.checkThread(params.id)));
      case "patchThread": {
        // Settings and close/reopen in one call (04-thread.md section 7). Every validation refusal comes before the first write. Settings are applied first (a refused configure restores the old record and throws), and only then is the thread closed or reopened, so a failed call never leaves a half-applied patch.
        const t = this.checkThread(params.id);
        const body = ThreadPatchSchema.safeParse(await readJson(req));
        if (!body.success) throw new HttpError("invalid_request", "body must be {tier?: main|smart|fast, autoShip?: boolean, steer?: boolean, color?: <palette key>|null, closed?: boolean} with at least one");
        const { closed, color, ...rest } = body.data;
        const hasSettings = color !== undefined || Object.keys(rest).length > 0;
        if (hasSettings && (t.isChild || t.summary.kind === "process")) throw new HttpError("invalid_request", `a ${t.summary.kind} thread has no composer settings`);
        if (closed !== undefined) this.checkFeatureThread(params.id);
        const reopening = closed === false && !!t.summary.closed;
        if (reopening) {
          const graduated = await this.closedReasonOf(t.summary.boundWorkItem ?? "", t.summary.id);
          if (graduated) {
            if (t.summary.closedReason !== graduated) this.markClosed(t, graduated);
            throw new HttpError("thread_graduated", "the work item has graduated or is archived; its thread stays closed");
          }
        }
        if (hasSettings) {
          const prev = t.settings;
          const next: ThreadSettings = { ...prev, ...rest };
          if (color === null) delete next.color;
          else if (color !== undefined) next.color = color;
          if (next.tier !== prev.tier && !this.opts.conversations?.setTier) throw new HttpError("invalid_request", "this wolf cannot switch model tiers");
          // Record first (a refused save changes nothing), then apply; a refused configure puts the old record back.
          this.persistSettings(t, next);
          try {
            await t.applySettings(next);
          } catch (e) {
            try { this.persistSettings(t, prev); } catch { /* best effort */ }
            throw new HttpError("engine_error", `could not switch to the ${next.tier} tier: ${e instanceof Error ? e.message : String(e)}`);
          }
          this.mirrorAutoShip(t);
        }
        // Close is idempotent: an already closed thread keeps its reason (graduated stays graduated).
        if (closed === true && !t.summary.closed) this.markClosed(t, CLOSED_BY_OWNER);
        if (reopening) {
          const saved = this.opts.den ? loadThreads(this.opts.den).find((s) => s.id === t.summary.id) : undefined;
          const { closed: _c, closedReason: _r, ...open } = t.summary;
          t.summary = open;
          if (this.opts.den && saved) {
            const { closedReason: _drop, ...keep } = saved;
            saveThread(this.opts.den, keep, (e) => this.opts.onError?.(e));
          }
          this.closeChecks.delete(t.summary.id);
        }
        const summary = t.threadSummary();
        this.emitWolf({ type: "thread-updated", thread: summary });
        return this.json(res, 200, summary);
      }
      case "getThreadContext":
        return this.json(res, 200, await this.checkThread(params.id).contextStats());
      case "compactThread": {
        const t = this.checkThread(params.id);
        const body = CompactBodySchema.safeParse((await readJson(req)) ?? {});
        if (!body.success) throw new HttpError("invalid_request", "body must be {instructions?: string}");
        const announce = () => this.emitWolf({ type: "thread-updated", thread: t.threadSummary() });
        try {
          await t.compact(body.data.instructions?.trim() || undefined, announce);
        } catch (e) {
          throw new HttpError("engine_error", `could not compact: ${e instanceof Error ? e.message : String(e)}`);
        }
        announce();
        return this.json(res, 200, { accepted: true });
      }
      case "archiveThread": {
        const t = this.checkFeatureThread(params.id);
        t.summary = { ...t.summary, archived: true };
        if (this.opts.den) setThreadArchived(this.opts.den, t.summary.id, true, (e) => this.opts.onError?.(e));
        this.emitWolf({ type: "thread-updated", thread: t.threadSummary() });
        return this.json(res, 200, { archived: true });
      }
      case "getSessionSizes": {
        this.checkWolf(params.name);
        const den = this.opts.den;
        const featureConversationIds = den ? loadThreads(den, (e) => this.opts.onError?.(e)).map((s) => s.conversationId) : [];
        return this.json(res, 200, sessionSizesByType(den, { homeConversationId: String(this.home.conv.id), featureConversationIds }));
      }
      case "removeThread": {
        const t = this.checkFeatureThread(params.id);
        if (!t.summary.closed) throw new HttpError("thread_open", "close the thread before removing it");
        // Stop its sub-agents, detach the live thread, drop the registry record. The engine has no conversation-delete API:
        // the stored conversation rows stay. The work item is never touched.
        this.subagents?.closeChildrenOf(t.summary.id);
        t.supersedePending();
        void this.classifier?.drop(t.summary.id).catch(() => undefined);
        this.threads.delete(t.summary.id);
        await t.close().catch(() => {});
        if (this.opts.den) removeThread(this.opts.den, t.summary.id, (e) => this.opts.onError?.(e));
        this.closeChecks.delete(t.summary.id);
        this.emitWolf({ type: "thread-updated", thread: { ...t.threadSummary(), closed: true } });
        return this.json(res, 200, { removed: true });
      }
      case "getThreadModel": {
        const t = this.checkThread(params.id);
        const den = this.opts.den;
        const stored = den ? loadThreadModel(den, t.summary.id, t.summary.kind === "home") : null;
        return this.json(res, 200, { model: stored, ...this.effectiveModelView(t, stored) });
      }
      case "putThreadModel": {
        const t = this.checkThread(params.id);
        if (t.isChild || t.summary.kind === "process") throw new HttpError("invalid_request", `a ${t.summary.kind} thread has no model setting`);
        const body = ThreadModelSchema.safeParse(await readJson(req));
        if (!body.success) throw new HttpError("invalid_request", "body must be {model: {provider, id} | null}");
        const den = this.opts.den;
        if (!den) throw new HttpError("memory_unavailable", "this wolf has no den to keep a model in");
        if (body.data.model) await this.assertPickableModel(body.data.model);
        if (!saveThreadModel(den, t.summary.id, t.summary.kind === "home", body.data.model, (e) => this.opts.onError?.(e))) throw new HttpError("invalid_request", `thread ${t.summary.id} keeps no settings`);
        // Takes effect from the next turn; a running turn finishes on the model it started with.
        await t.refreshModel().catch((e) => this.opts.onError?.(e));
        this.emitWolf({ type: "thread-updated", thread: t.threadSummary() });
        return this.json(res, 200, { ...body.data, ...this.effectiveModelView(t, body.data.model) });
      }
      // --- thread focus ---
      case "getThreadFocus": {
        const t = this.checkThread(params.id);
        return this.json(res, 200, this.focusView(t));
      }
      case "putThreadFocus": {
        const t = this.checkThread(params.id);
        if (t.isChild || t.summary.kind === "process") throw new HttpError("invalid_request", `a ${t.summary.kind} thread cannot be focused`);
        await this.assertOpen(t);
        const body = PutThreadFocusBodySchema.safeParse(await readJson(req));
        if (!body.success) throw new HttpError("invalid_request", "body must be {workspace?, itemId?} with at least one");
        if (!this.opts.den) throw new HttpError("memory_unavailable", "this wolf has no den to keep a focus in");
        await this.moveFocus(t, body.data);
        return this.json(res, 200, this.focusView(t));
      }
      case "deleteThreadFocus": {
        const t = this.checkThread(params.id);
        if (this.opts.den && readFocus(this.opts.den, t.summary.id)) {
          const prevItem = readFocus(this.opts.den, t.summary.id)?.itemId ?? null;
          writeFocus(this.opts.den, t.summary.id, null);
          this.emitWolf({ type: "thread-updated", thread: t.threadSummary() });
          this.emitFocusChanged(t, prevItem);
        }
        return this.json(res, 200, this.focusView(t));
      }
      // --- end thread focus ---
      case "listChildren": {
        const t = this.checkThread(params.id);
        // Default: live children plus the 20 most recent settled ones finished within 24 h, settled ones without the workspace lookup.
        // `?all=1` returns every child with workspaces (the subagent modal's done list).
        const all = url.searchParams.get("all") === "1";
        const kids = this.subagents?.children(t.summary.id) ?? [];
        const isSettled = (s: AnyThreadSummary) => s.state === "done" || s.state === "failed" || s.state === "stopped";
        if (all) return this.json(res, 200, { items: await Promise.all(kids.map((c) => this.withWorkspace(c))), next: null });
        const cutoff = Date.now() - 24 * 3600_000;
        const finished = (s: AnyThreadSummary) => (s.finishedAt ? Date.parse(s.finishedAt) : 0);
        const recent = kids
          .filter((s) => isSettled(s) && finished(s) >= cutoff)
          .sort((a, b) => finished(b) - finished(a))
          .slice(0, 20);
        const keep = new Set(recent.map((s) => s.id));
        const listed = kids.filter((s) => !isSettled(s) || keep.has(s.id));
        return this.json(res, 200, { items: await Promise.all(listed.map((s) => (isSettled(s) ? s : this.withWorkspace(s)))), next: null });
      }
      case "getLedger": {
        const t = this.checkThread(params.id);
        const entries = this.subagents?.ledgerOf(t.summary.id);
        if (!entries) throw new HttpError("not_found", `thread ${t.summary.id} has no ledger`);
        return this.json(res, 200, { entries });
      }
      case "getThread": {
        const rawLimit = url.searchParams.get("limit");
        let limit: number | undefined;
        if (rawLimit !== null) {
          limit = Number(rawLimit);
          if (!Number.isInteger(limit) || limit < 1) throw new HttpError("invalid_request", "limit must be a positive integer");
        }
        const before = url.searchParams.get("before");
        if (before !== null && limit === undefined) throw new HttpError("invalid_request", "before needs limit");
        const detail = this.checkThread(params.id).detail({ ...(limit !== undefined ? { limit } : {}), ...(before ? { before } : {}) });
        return this.json(res, 200, await this.withWorkspace(detail));
      }
      // ---- header git tree ----
      case "getWorkspaceStatus": {
        const t = this.checkThread(params.id);
        const ws = await this.workspaceOf(t);
        if (!ws) throw new HttpError("not_found", `thread ${t.summary.id} has no git workspace`);
        return this.json(res, 200, await this.gitInfo.status(ws, this.subagents?.liveWorktrees(t.summary.id) ?? []));
      }
      case "getWorkspaceBranches": {
        const dir = this.opts.workspace;
        if (this.opts.workspaceId && params.id !== this.opts.workspaceId) throw new HttpError("not_found", `workspace ${params.id} is not served by this wolf`);
        if (!dir || this.opts.capabilities?.status === false) throw new HttpError("not_found", `workspace ${params.id} has no git status`);
        // The wolf's own checked-out branch is home; the main checkout's when the wolf's directory is detached (a fully detached repo keeps "HEAD", as before).
        const here = await this.gitInfo.branchOf(dir);
        const home = here && here !== "HEAD" ? here : await this.gitInfo.mainBranch(dir);
        if (!home) throw new HttpError("not_found", `workspace ${params.id} is not a git checkout`);
        const tree = await this.gitInfo.branches(dir, home, params.id!);
        // Live threads by branch (a parent thread wins over its subagent), work items by the `feat/<id>-` name.
        const live = new Map<string, string>();
        const baseOf = new Map<string, string>(); // branch -> the base its thread was cut from
        for (const t of [...this.threads.values()]) {
          if (t.threadSummary().archived) continue;
          const ws = await this.workspaceOf(t).catch(() => undefined);
          // Gone: archived above, or its checkout no longer exists on disk. The branch row stays; only the thread link goes.
          if (ws && !existsSync(ws.path)) continue;
          const b = ws?.branch;
          if (b && (!live.has(b) || t.threadSummary().kind !== "subagent")) live.set(b, t.summary.id);
          if (b && ws?.base) baseOf.set(b, ws.base.replace(/^origin\//, ""));
        }
        const known = new Set(tree.branches.map((b) => b.name));
        const workDomain = this.opts.domains?.length === 1 ? this.opts.domains[0] : undefined;
        return this.json(res, 200, {
          ...tree,
          branches: tree.branches.map((b) => {
            const w = b.kind === "feature" ? /^feat\/([A-Za-z0-9]{7})-/.exec(b.name) : null;
            const thread = live.get(b.name);
            const base = baseOf.get(b.name);
            const parent = b.kind === "feature" && base && base !== b.name && known.has(base) ? base : b.parent;
            return { ...b, parent, ...(thread ? { thread } : {}), ...(w && workDomain ? { workId: `work-${workDomain}-${w[1]}` } : {}) };
          }),
        });
      }
      case "getThreadCost": {
        const t = this.checkThread(params.id);
        return this.json(res, 200, (await this.opts.threadCosts?.get(t.summary.id)) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0, usd: null, partial: true });
      }
      case "getThreadGit": {
        const t = this.checkThread(params.id);
        const ws = await this.workspaceOf(t);
        if (!ws) return this.json(res, 200, { worktree: null });
        return this.json(res, 200, await this.gitInfo.row(ws));
      }
      // ---- /header git tree ----
      case "submit": {
        const t = this.checkThread(params.id);
        await this.assertOpen(t);
        const body = SubmitBodySchema.safeParse(await readJson(req));
        if (!body.success) throw new HttpError("invalid_request", "body must be {input, whenBusy: steer|followUp|reject}");
        const refs = body.data.attachments ?? [];
        if (body.data.input.trim() === "" && refs.length === 0) throw new HttpError("invalid_request", "input is required");
        // The owner is active this hour: the clock the promote pass ages topics by. Never fails a submit.
        if (this.opts.den) { try { recordOwnerMessage(this.opts.den); } catch { /* best effort */ } }
        // A subagent's messages from the operator go through its manager: ledger, resume, state.
        if (t.isChild && this.subagents) return this.json(res, 200, await this.subagents.submitFromOwner(t.summary.id, body.data.input, body.data.whenBusy, refs));
        // Folder workspace: threads share one folder, parallel turns are allowed but each is told (ADR 0119 §5).
        const parallel = this.opts.capabilities?.isolate === false && t.status() !== "busy" ? await this.parallelFolderNotice(t) : "";
        const ack = await t.submit(parallel + body.data.input, body.data.whenBusy, refs, { fromOwner: true });
        if (this.classifier && !t.isChild && t.summary.kind !== "process") this.classifier.ownerMessage(t.summary.id, body.data.input); // only a message that was accepted
        return this.json(res, 200, ack);
      }
      case "uploadAttachment": {
        try {
          this.checkThread(params.id);
          if (!this.opts.den) throw new HttpError("invalid_request", "this wolf has no den to store attachments in");
        } catch (e) {
          // The body is unread: let the client finish writing and read the error.
          throw e instanceof HttpError ? new HttpError(e.code, e.message, 0) : e;
        }
        const declared = Number(req.headers["content-length"]);
        if (Number.isFinite(declared) && declared > ATTACHMENT_MAX_BYTES) {
          throw new HttpError("invalid_request", `attachment too large (limit ${ATTACHMENT_MAX_BYTES} bytes)`, 0);
        }
        const bytes = await readBytes(req, ATTACHMENT_MAX_BYTES);
        const rawName = req.headers[ATTACHMENT_NAME_HEADER.toLowerCase()];
        let name: string | undefined;
        try {
          name = typeof rawName === "string" ? decodeURIComponent(rawName) : undefined;
        } catch {
          name = undefined;
        }
        try {
          return this.json(res, 201, storeAttachment(this.opts.den, params.id, bytes, req.headers["content-type"] ?? "", name));
        } catch (e) {
          if (e instanceof AttachmentError) throw new HttpError("invalid_request", e.message);
          throw e;
        }
      }
      case "getAttachment": {
        this.checkThread(params.id);
        if (!this.opts.den) throw new HttpError("not_found", `unknown attachment ${params.attachmentId}`);
        let file;
        try {
          file = loadAttachment(this.opts.den, params.id, params.attachmentId);
        } catch (e) {
          // loadAttachment only accepts a UUID that names a file in this thread's directory: no traversal.
          if (e instanceof AttachmentError) throw new HttpError("not_found", e.message);
          throw e;
        }
        res.writeHead(200, {
          "Content-Type": file.mimeType,
          "Content-Length": file.bytes.length,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, max-age=31536000, immutable",
          "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        });
        res.end(file.bytes);
        return;
      }
      case "getDiagram": {
        this.checkThread(params.id);
        // By id only: diagramPath accepts exactly a published `viz-<slug>-<ms>.png` of this wolf's viz dir, never a path.
        const file = this.opts.den ? diagramPath(this.opts.den, params.diagramId, this.opts.env) : undefined;
        if (!file) throw new HttpError("not_found", `unknown diagram ${params.diagramId}`);
        const bytes = readFileSync(file);
        res.writeHead(200, {
          "Content-Type": "image/png",
          "Content-Length": bytes.length,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, max-age=31536000, immutable",
          "Content-Security-Policy": "default-src 'none'; sandbox",
        });
        res.end(bytes);
        return;
      }
      case "withdrawSubmission": {
        const t = this.checkThread(params.id);
        if (!/^[1-9]\d*$/.test(params.messageId)) throw new HttpError("not_found", `submission ${params.messageId}`);
        // A subagent's owner messages go through its manager (submitFromOwner), not this thread's engine queue: nothing here to take back.
        if (t.isChild && this.subagents) throw new HttpError("conflict", "a subagent's queued messages cannot be withdrawn");
        await t.withdraw(params.messageId);
        return this.json(res, 200, { ok: true });
      }
      case "abort": {
        const t = this.checkThread(params.id);
        if (t.isChild && this.subagents) await this.subagents.abortFromOwner(t.summary.id);
        else await t.abort();
        return this.json(res, 200, { ok: true });
      }
      case "streamThread":
        return this.checkThread(params.id).stream(req, res, url, this.boot);
      case "streamWolfActivity":
        this.checkWolf(params.name);
        return this.activityStream(req, res, url);
      case "streamWorkspaceEvents":
        this.checkWolf(params.name);
        return this.workspaceEvents().subscribe(req, res);
      case "workspaceCleanupPlan": {
        this.checkWolf(params.name);
        return this.json(res, 200, await this.workspaceOps().cleanupPlan(await this.withRepo(this.parseOpsBody(WorkspaceCleanupPlanBodySchema, await readJson(req)), url)));
      }
      case "workspaceCleanupApply": {
        this.checkWolf(params.name);
        return this.json(res, 200, await this.workspaceOps().cleanupApply(await this.withRepo(this.parseOpsBody(WorkspaceCleanupApplyBodySchema, await readJson(req)), url)));
      }
      case "workspaceRebuildPlan": {
        this.checkWolf(params.name);
        return this.json(res, 200, await this.workspaceOps().rebuildPlan(await this.withRepo(this.parseOpsBody(WorkspaceRebuildPlanBodySchema, await readJson(req)), url)));
      }
      case "workspaceRebuildStart": {
        this.checkWolf(params.name);
        return this.json(res, 202, await this.workspaceOps().rebuildStart(await this.withRepo(this.parseOpsBody(WorkspaceRebuildBodySchema, await readJson(req)), url)));
      }
      case "getWorkspaceRebuild":
        this.checkWolf(params.name);
        return this.json(res, 200, this.workspaceOps().rebuildJob(params.jobId));
      case "abortWorkspaceRebuild":
        this.checkWolf(params.name);
        return this.json(res, 200, this.workspaceOps().rebuildAbort(params.jobId));
      case "getWorkspaceTree":
        this.checkWolf(params.name);
      {
        const api = this.workspaceApi();
        const base = url.searchParams.get("root") ?? resolveContext(this.contexts(), url.searchParams.get("workspace"), this.defaultContext())?.dir ?? null;
        const target = await resolveRepoParam(api, base, url.searchParams.get("repo"));
        await viewValidated(api, target, (r) => this.viewRoot(r));
        return this.json(res, 200, await workspaceTree(api, target, url.searchParams.get("fresh") === "1"));
      }
      case "getThreadChanges":
        this.checkThread(params.id);
        return this.json(res, 200, threadChangeList(this.workspaceApi(), params.id, this.contexts().get(url.searchParams.get("workspace") ?? "")?.dir));
      case "getThreadChangeSet":
        this.checkThread(params.id);
        return this.json(res, 200, threadChangeSet(this.workspaceApi(), params.id, params.setId));
      case "getWorkspaceDiff":
        this.checkWolf(params.name);
        return this.json(res, 200, await workspaceDiff(this.workspaceApi(), url.searchParams.get("set"), url.searchParams.get("path")));
      case "getWorkspaceBaseDiff":
        this.checkWolf(params.name);
        return this.json(res, 200, await workspaceBaseDiff(this.workspaceApi(), url.searchParams.get("set")));
      case "getWorkspaceListing":
        this.checkWolf(params.name);
        await viewValidated(this.workspaceApi(), url.searchParams.get("root"), (r) => this.viewRoot(r));
        return this.json(res, 200, await workspaceListing(this.workspaceApi(), url.searchParams.get("root"), url.searchParams.get("dir")));
      case "getWorkspaceFile":
        this.checkWolf(params.name);
        return this.json(res, 200, await workspaceFile(this.workspaceApi(), url.searchParams.get("root"), url.searchParams.get("path"), url.searchParams.get("max")));
      case "streamWolfEvents":
        this.checkWolf(params.name);
        return this.memoryStream(req, res);
      case "consolidateMemory": {
        this.checkWolf(params.name);
        const actions = this.memoryActions();
        // Consolidate shares the promote queue: refuse now rather than hold the request behind a long job.
        if (actions.isBusy() || actions.isConsolidating?.() || this.consolidating) throw new HttpError("memory_busy", "a promote or consolidation is running; retry when it finishes");
        // A consolidation takes minutes: start it, answer at once, report the outcome as consolidate_finished.
        const jobId = `consolidate-${randomUUID().slice(0, 8)}`;
        this.consolidating = { jobId };
        this.memoryBus?.emit({ type: "consolidate_started", domain: "memory", target: { kind: "session" }, jobId });
        // Started from an async function so a synchronous throw from consolidate() also ends in consolidate_finished.
        void (async () => actions.consolidate())()
          .then((r) => {
            const counts: ConsolidateResponse = {
              observationsProcessed: r.observationsProcessed,
              topicsCreated: r.topicsCreated,
              topicsMerged: r.topicsMerged,
              topicsSkipped: r.topicsSkipped,
              claimsSubmitted: r.claimsSubmitted,
              ...(r.recordsWritten !== undefined ? { recordsWritten: r.recordsWritten } : {}),
              ...(r.observationsPending !== undefined ? { observationsPending: r.observationsPending } : {}),
              ...(r.retryAt !== undefined ? { retryAt: r.retryAt } : {}),
              topicIds: r.topicIds ?? [],
            };
            this.lastConsolidate = { jobId, at: new Date().toISOString(), result: "finished", counts };
            this.consolidating = null;
            this.memoryBus?.emit({ type: "consolidate_finished", domain: "memory", target: { kind: "session" }, jobId, result: counts });
          })
          .catch((e: unknown) => {
            console.error(`[wolfd] consolidate failed: ${firstLine(e)}`);
            const message = "consolidation failed";
            this.lastConsolidate = { jobId, at: new Date().toISOString(), result: "failed", message };
            this.consolidating = null;
            this.memoryBus?.emit({ type: "consolidate_finished", domain: "memory", target: { kind: "session" }, jobId, error: message });
          });
        const body: ConsolidateStartedResponse = { jobId };
        return this.json(res, 202, body);
      }
      case "getMemorySettings":
      case "patchMemorySettings": {
        this.checkWolf(params.name);
        if (!this.opts.configFile) throw new HttpError("not_found", "this wolf has no wolf.yaml to configure");
        const store = (this.settingsStore ??= new WolfSettingsStore(this.opts.configFile, this.opts.env, this.opts.wolfHome));
        if (m.name === "getMemorySettings") {
          res.setHeader("ETag", `"${store.rawDoc().etag}"`); // the etag PATCH needs as If-Match, the wolf.yaml hash PUT /settings uses
          return this.json(res, 200, await readMemorySettingsView(store, this.opts.den, this.planContext()));
        }
        const ifMatch = typeof req.headers["if-match"] === "string" ? req.headers["if-match"].replace(/^W\//, "").replace(/^"|"$/g, "") : undefined;
        return this.json(res, 200, await patchMemorySettings(store, this.opts.den, await readJson(req), ifMatch, this.planContext()));
      }
      case "getMemoryPlan": {
        this.checkWolf(params.name);
        const { state, reason } = memoryState(this.memoryReadInput());
        if (state === "inert" || state === "off") throw new HttpError("memory_unavailable", reason);
        const doc = this.opts.configFile ? (this.settingsStore ??= new WolfSettingsStore(this.opts.configFile, this.opts.env, this.opts.wolfHome)).rawDoc().doc : {};
        return this.json(res, 200, await buildMemoryPlan({ ...this.planContext(), doc, den: this.opts.den!, query: Object.fromEntries(url.searchParams) }));
      }
      case "getMemoryStatus": {
        this.checkWolf(params.name);
        const thread = url.searchParams.get("thread");
        // The binding is per conversation: the asked thread's, else home's.
        const t = thread !== null ? this.checkThread(thread) : this.home;
        const bound = this.opts.den ? await readBound(this.opts.den, t.conv.id, this.opts.work ?? {}) : null;
        const status = await readMemoryStatus(this.memoryReadInput(), this.lastPromote(), bound, (this.opts.den ? memoryActionsFor(this.opts.den)?.promotingJob?.() : null) ?? null);
        const consolidating = this.consolidating ?? (this.opts.den && memoryActionsFor(this.opts.den)?.isConsolidating?.() ? { jobId: "auto" } : null);
        return this.json(res, 200, { ...status, ...(consolidating ? { consolidating } : {}), lastConsolidate: this.lastConsolidate });
      }
      case "getFrameFile": {
        this.checkWolf(params.name);
        if (!this.opts.wolfHome) throw new HttpError("not_found", "this wolf has no home to keep frames in");
        const framePath = url.searchParams.get("path");
        // A cheap version for pollers: the file's mtime and size. A matching If-None-Match is a 304 without reading the file.
        const st = await statFrame(this.opts.wolfHome, framePath);
        const etag = `"${Math.floor(st.mtimeMs).toString(36)}-${st.size.toString(36)}"`;
        const lastModified = new Date(st.mtimeMs).toUTCString();
        if (req.headers["if-none-match"] === etag) {
          res.writeHead(304, { ETag: etag, "Last-Modified": lastModified, "Cache-Control": "no-store" });
          res.end();
          return;
        }
        const bytes = await readFrameFile(this.opts.wolfHome, framePath);
        res.writeHead(200, {
          ETag: etag,
          "Last-Modified": lastModified,
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": bytes.length,
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "sandbox",
          "Cache-Control": "no-store",
        });
        res.end(bytes);
        return;
      }
      case "getMemoryTopic": {
        this.checkWolf(params.name);
        if (!isTopicId(params.id)) throw new HttpError("invalid_request", "malformed topic id");
        const scope = url.searchParams.get("scope");
        if (scope !== null && scope !== "den" && scope !== "session") throw new HttpError("invalid_request", "scope must be den or session");
        const { state, reason } = memoryState(this.memoryReadInput());
        if (state === "inert" || state === "off") throw new HttpError("memory_unavailable", reason);
        const topic = readMemoryTopic(this.opts.den!, params.id, scope ?? undefined);
        if (!topic) throw new HttpError("not_found", `topic ${params.id}`);
        return this.json(res, 200, topic);
      }
      case "getMemoryObservations": {
        this.checkWolf(params.name);
        const rawLimit = url.searchParams.get("limit");
        if (rawLimit !== null && !/^[1-9]\d{0,6}$/.test(rawLimit)) throw new HttpError("invalid_request", "limit must be a positive integer");
        const { state, reason } = memoryState(this.memoryReadInput());
        if (state === "inert" || state === "off") throw new HttpError("memory_unavailable", reason);
        return this.json(res, 200, await readMemoryObservations(this.opts.den!, rawLimit === null ? undefined : Number(rawLimit), this.opts.work ?? {}, Date.now(), url.searchParams.get("cursor")));
      }
      case "getMemorySessionTopics": {
        this.checkWolf(params.name);
        const { state, reason } = memoryState(this.memoryReadInput());
        if (state === "inert" || state === "off") throw new HttpError("memory_unavailable", reason);
        const rawTopicLimit = url.searchParams.get("limit");
        if (rawTopicLimit !== null && !/^[1-9]\d{0,6}$/.test(rawTopicLimit)) throw new HttpError("invalid_request", "limit must be a positive integer");
        return this.json(res, 200, readSessionTopics(this.opts.den!, { ...(rawTopicLimit === null ? {} : { limit: Number(rawTopicLimit) }), cursor: url.searchParams.get("cursor") }));
      }
      case "putMemoryKeepLocal": {
        this.checkWolf(params.name);
        if (!isTopicId(params.id)) throw new HttpError("invalid_request", "malformed topic id");
        const body = KeepLocalBodySchema.safeParse(await readJson(req));
        if (!body.success) throw new HttpError("invalid_request", "body must be {keepLocal: boolean}");
        const { state, reason } = memoryState(this.memoryReadInput());
        if (state === "inert" || state === "off") throw new HttpError("memory_unavailable", reason);
        if (!setTopicKeepLocal(this.opts.den!, params.id, body.data.keepLocal)) throw new HttpError("not_found", `topic ${params.id}`);
        return this.json(res, 200, { id: params.id, keepLocal: body.data.keepLocal });
      }
      case "getMemoryTree": {
        this.checkWolf(params.name);
        const { state, reason } = memoryState(this.memoryReadInput());
        if (state === "inert" || state === "off") throw new HttpError("memory_unavailable", reason);
        return this.json(res, 200, await readMemoryTree(this.opts.den!, this.opts.work ?? {}));
      }
      case "getMemoryNodeObservations": {
        this.checkWolf(params.name);
        if (params.workId !== "den" && !isWorkId(params.workId)) throw new HttpError("invalid_request", "malformed work id");
        const rawLimit = url.searchParams.get("limit");
        if (rawLimit !== null && !/^[1-9]\d{0,6}$/.test(rawLimit)) throw new HttpError("invalid_request", "limit must be a positive integer");
        const { state, reason } = memoryState(this.memoryReadInput());
        if (state === "inert" || state === "off") throw new HttpError("memory_unavailable", reason);
        return this.json(res, 200, await readMemoryNode(this.opts.den!, params.workId, this.opts.work ?? {}, rawLimit === null ? undefined : Number(rawLimit)));
      }
      case "listWork": {
        this.checkWolf(params.name);
        const domain = url.searchParams.get("domain");
        if (!domain) throw new HttpError("invalid_request", "domain is required");
        const flag = url.searchParams.get("graduated");
        if (flag !== null && flag !== "true" && flag !== "false") throw new HttpError("invalid_request", "graduated must be true or false");
        const r = await readWorkList(domain, flag === "true", this.opts.work ?? {});
        if (r.kind === "unconfigured") throw new HttpError("memory_unavailable", "no Work API configured on this wolf (WORK_ENDPOINT / WORK_TOKEN)");
        if (r.kind === "error") throw new HttpError("engine_error", `work API: ${r.message}`);
        return this.json(res, 200, { items: r.items });
      }
      case "getWorkRecord": {
        this.checkWolf(params.name);
        if (!isWorkId(params.id)) throw new HttpError("invalid_request", "malformed work item id");
        const r = await readWorkRecord(params.id, this.opts.work ?? {});
        if (r.kind === "unconfigured") throw new HttpError("memory_unavailable", "no Work API configured on this wolf (WORK_ENDPOINT / WORK_TOKEN)");
        if (r.kind === "not_found") throw new HttpError("not_found", `work item ${params.id}`);
        if (r.kind === "error") throw new HttpError("engine_error", `work API: ${r.message}`);
        return this.json(res, 200, r.value);
      }
      case "previewGraduation": {
        const actions = this.graduationFor(params);
        const job = this.graduationJobs.start(
          params.name,
          params.id,
          "preview",
          async () => ({ kind: "preview", preview: await actions.preview(params.id) }),
          (e) => this.graduationFailure(e),
        );
        return this.json(res, 200, job);
      }
      case "confirmGraduation": {
        const parsed = GraduationConfirmBodySchema.safeParse(await readJson(req));
        const actions = this.graduationFor(params, () => {
          if (!parsed.success) throw new HttpError("invalid_request", "body must be {token}");
        });
        if (!parsed.success) throw new HttpError("invalid_request", "body must be {token}");
        const token = parsed.data.token;
        const job = this.graduationJobs.start(
          params.name,
          params.id,
          "confirm",
          async () => {
            const done = await actions.confirm(params.id, token);
            // Filed, not graduated: the hub graduates on the owner's approval, and onApprovedRequest closes the feature threads then.
            const result: GraduationResult = {
              graduated: false,
              requestId: done.requestId,
              status: done.status,
              entries: done.entries,
              archived: done.archived,
              lateFolded: done.lateFolded,
              unbound: done.unbound,
              closedThreads: [],
            };
            return { kind: "confirm", result };
          },
          (e) => this.graduationFailure(e),
        );
        return this.json(res, 200, job);
      }
      case "graduationStatus": {
        const actions = this.graduationFor(params);
        // A preview that could be approved is only shown while the feature thread is idle: a stale tab cannot approve a running feature.
        const reply = (body: { state: string; [k: string]: unknown }) => {
          const busy = body.state === "preview_ready" ? this.threadRunningReason(params.id) : undefined;
          if (busy) throw new HttpError("thread_running", `${THREAD_RUNNING_MESSAGE}: ${busy}`);
          return this.json(res, 200, body);
        };
        const known = this.graduationJobs.get(params.name, params.id);
        // A confirm that failed for another reason than a stale token left the preview valid: it is ready to confirm again.
        const retryable = known?.state === "error" && known.kind === "confirm" && known.code !== "preview_stale";
        if (known && !retryable) return reply(known);
        // No job in memory (wolfd restarted), or a failed confirm: a preview whose token file is still fresh is ready to confirm.
        const preview = await actions.pendingPreview(params.id).catch(() => undefined);
        if (!preview && known) return reply(known);
        if (preview && known?.state === "error") return reply({ state: "preview_ready", preview, lastError: { kind: known.kind, code: known.code, message: known.message } });
        return reply(preview ? { state: "preview_ready", preview } : { state: "none" });
      }
      case "graduationObservations": {
        const actions = this.graduationFor(params);
        try {
          return this.json(res, 200, await actions.observations(params.id));
        } catch (e) {
          const f = this.graduationFailure(e);
          throw new HttpError(f.code, f.message);
        }
      }
      case "getKbGraph": {
        this.checkWolf(params.name);
        const roots = this.requireKb();
        const flag = (k: string): boolean => {
          const v = url.searchParams.get(k);
          if (v === null || v === "false") return false;
          if (v === "true") return true;
          throw new HttpError("invalid_request", `${k} must be true or false`);
        };
        const domain = url.searchParams.get("domain") ?? undefined;
        // The den layer is this wolf's own den only, never another wolf's; with no den it reports itself off.
        const denTopics = flag("denTopics") && this.opts.den !== undefined;
        const den = denTopics && this.opts.den ? { wolf: this.name, topics: readDenTopics(this.opts.den) } : undefined;
        // Work items come from the Work API; unreachable or unconfigured, the builder falls back to the KB work files.
        // Scoped to the requested domain, or one read per domain the graph covers (never the whole list).
        const work = await fetchWorkSources(this.opts.work?.endpoint || process.env.WORK_ENDPOINT, this.opts.work?.token || process.env.WORK_TOKEN, domain ? [domain] : listDomainDirs(roots.kbBase));
        try {
          return this.json(res, 200, buildKbGraph(roots, { domain, archivedWork: flag("archivedWork"), denTopics, den, work }));
        } catch (e) {
          if (e instanceof UnknownDomainError) throw new HttpError("not_found", `domain ${e.domain}`);
          throw e;
        }
      }
      case "getKbEntry": {
        this.checkWolf(params.name);
        const roots = this.requireKb();
        if (!/^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/.test(params.id)) throw new HttpError("invalid_request", "malformed entry id");
        const entry = readKbEntry(roots, params.id);
        if (!entry) throw new HttpError("not_found", `entry ${params.id}`);
        return this.json(res, 200, entry);
      }
      case "flushWorkObservations": {
        // F7-8: workerd's observations.flush command lands here. Pushes this item's pooled tagged observations to the hub.
        this.checkWolf(params.name);
        const fb = WolfFlushObservationsBodySchema.safeParse(await readJson(req));
        if (!fb.success) throw new HttpError("invalid_request", "body must be {workId}");
        if (!this.opts.den || !this.opts.hubEvents) throw new HttpError("memory_unavailable", "this wolf has no den or hub to push observations to");
        const pushed = await flushWorkObservations({ den: this.opts.den, workId: fb.data.workId, wolf: params.name, target: this.opts.hubEvents }).catch((e: unknown) => {
          console.error(`[wolfd] observation flush failed: ${firstLine(e)}`);
          throw new HttpError("memory_unavailable", "the hub did not take the observations");
        });
        return this.json(res, 200, pushed);
      }
      case "graduationBusy": {
        // F7-9: workerd's graduation.busy command lands here. The hub refuses a graduation preview while the assignee's feature thread runs.
        this.checkWolf(params.name);
        const bb = WolfGraduationBusyBodySchema.safeParse(await readJson(req));
        if (!bb.success) throw new HttpError("invalid_request", "body must be {workId}");
        const reason = this.threadRunningReason(bb.data.workId);
        return this.json(res, 200, { busy: reason !== undefined, ...(reason ? { reason } : {}) });
      }
      case "graduationPromote": {
        // F9d: workerd's graduation.promote command lands here: the item graduated while this machine was away. Once per item (the live event shares the ledger).
        this.checkWolf(params.name);
        const pb = WolfGraduationPromoteBodySchema.safeParse(await readJson(req));
        if (!pb.success) throw new HttpError("invalid_request", "body must be {workId}");
        return this.json(res, 200, { status: await this.promoteOnce(pb.data.workId) });
      }
      case "promoteMemory": {
        this.checkWolf(params.name);
        const actions = this.memoryActions();
        if (!actions.promoteEnabled) throw new HttpError("promote_unavailable", "promote needs KB roots (KB_BASE and KB_OPS); this wolf has none");
        // Optional body {ids}: promote only those topics. No body (or a malformed one): every topic.
        const pbody = PromoteBodySchema.safeParse(await readJson(req));
        const ids = pbody.success ? pbody.data.ids : undefined;
        const start = actions.promote(ids?.length ? { ids } : undefined);
        // The extension emits promote_started/finished/failed itself; `done` is only observed here so a failed job
        // is not an unhandled rejection.
        if (start.status === "started") start.done.catch(() => {});
        const body: PromoteResponse = { jobId: start.jobId, status: start.status };
        return this.json(res, 202, body);
      }
      default: {
        const unserved: never = m.name; // every WOLFD_ROUTE_NAMES row has a case (typecheck), and every case a row
        throw new HttpError("not_found", `no route ${url.pathname} (${String(unserved)})`);
      }
    }
  }

  /**
   * The KB roots for a KB route. The graph and entry routes are read-only and served by any wolf with KB roots (a
   * non-librarian reads its Syncthing mirror); a wolf without them (no KB_BASE / KB_OPS) answers `kb_unavailable` (409).
   * The pipeline route additionally requires the librarian (checked at the route).
   */
  private requireKb(): KbRoots {
    if (!this.opts.kbRoots) throw new HttpError("kb_unavailable", "this wolf has no KB roots (KB_BASE and KB_OPS)");
    return this.opts.kbRoots;
  }

  /** How the last promote on this den ended (the bus keeps it; in memory only, so null after a restart). */
  private lastPromote(): LastPromote | null {
    const ev = this.memoryBus?.lastPromoteEvent?.();
    if (ev?.type === "promote_finished") return { jobId: ev.jobId, at: ev.timestamp, result: "finished", consolidated: ev.consolidated, contributions: ev.contributions };
    if (ev?.type === "promote_failed") return { jobId: ev.jobId, at: ev.timestamp, result: "failed", message: ev.message };
    return null;
  }

  private planContext() {
    const c = this.opts.memoryConfig?.consolidation;
    return { wolf: this.name, ...(c ? { running: { threshold: c.threshold, poolTarget: c.poolTarget, trigger: c.trigger } } : {}), ...(this.opts.wolfHome ? { wolfHome: this.opts.wolfHome } : {}), ...(this.opts.env ? { env: this.opts.env } : {}), ...(this.opts.modelTable ? { modelTable: this.opts.modelTable } : {}) };
  }

  private memoryReadInput() {
    return {
      den: this.opts.den,
      extensionInstalled: this.opts.memoryExtension,
      running: this.opts.den ? memoryActionsFor(this.opts.den) !== undefined : false,
      config: this.opts.memoryConfig ?? { sandbox: false, consolidation: { threshold: DEFAULT_CONSOLIDATION.threshold, poolTarget: DEFAULT_CONSOLIDATION.poolTarget, trigger: DEFAULT_CONSOLIDATION.trigger, interval: DEFAULT_CONSOLIDATION.interval } },
    };
  }

  /** The memory extension's actions for this wolf; `memory_unavailable` when memory is inert or not loaded. */
  private memoryActions(): MemoryActions {
    const actions = this.opts.den ? memoryActionsFor(this.opts.den) : undefined;
    if (!actions) {
      const why =
        this.opts.memoryExtension === false
          ? "memory is off: the memory extension is not loaded (add `memory` to extensions in wolf.yaml)"
          : this.opts.memoryExtension === true
            ? "memory is inert: the extension is loaded but gated off (set `sandbox` or `memory.live` in wolf.yaml)"
            : "memory is inert or not loaded on this wolf";
      throw new HttpError("memory_unavailable", why);
    }
    return actions;
  }

  private json(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  }

  private sendError(res: ServerResponse, e: HttpError, req?: IncomingMessage): void {
    if (e.drain !== undefined && req) drainBounded(req, e.drain);
    res.writeHead(ERROR_HTTP_STATUS[e.code], { "Content-Type": "application/json", [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION), ...(e.details?.retryAfterSeconds ? { "Retry-After": String(e.details.retryAfterSeconds) } : {}) });
    res.end(JSON.stringify({ code: e.code, message: e.message, retryable: e.code === "busy" || e.code === "memory_busy" || e.code === "rate_limited", ...(e.details ? { details: e.details } : {}) }));
  }

  // ------------------------------------------------------------ state

  /** The wolf's chosen color, read live from wolf.yaml so a Settings change shows without a restart. */
  private colorField(): { color?: ThreadColor } {
    if (!this.opts.configFile) return {};
    const store = (this.settingsStore ??= new WolfSettingsStore(this.opts.configFile, this.opts.env, this.opts.wolfHome));
    const color = store.color() as ThreadColor | undefined;
    return color ? { color } : {};
  }

  private wolfSummary(): WolfSummary {
    return { id: this.name, name: this.name, host: this.host, status: [...this.threads.values()].some((t) => t.isRunning) ? "busy" : "online", librarian: this.opts.librarian === true, kbReadable: this.opts.kbRoots !== undefined, ...this.colorField() };
  }

  private checkWolf(name: string): void {
    if (name !== this.name) throw new HttpError("not_found", `wolf ${name}`);
  }

  /** Threads above (parent first) or below (children, then theirs) `id`, walked by `parentThreadId`; a cycle ends the walk. */
  private relatives(id: string, dir: "up" | "down"): ThreadRuntime[] {
    const out: ThreadRuntime[] = [];
    const seen = new Set<string>([id]);
    if (dir === "up") {
      for (let p = this.threads.get(id)?.summary.parentThreadId; p && !seen.has(p); p = this.threads.get(p)?.summary.parentThreadId) {
        seen.add(p);
        const t = this.threads.get(p);
        if (t) out.push(t);
      }
      return out;
    }
    const queue = [id];
    while (queue.length) {
      const cur = queue.shift() as string;
      for (const t of this.threads.values()) {
        if (t.summary.parentThreadId !== cur || seen.has(t.summary.id)) continue;
        seen.add(t.summary.id);
        out.push(t);
        queue.push(t.summary.id);
      }
    }
    return out;
  }

  private checkFeatureThread(id: string): ThreadRuntime {
    const t = this.checkThread(id);
    if (t.isChild || t.summary.kind !== "feature") throw new HttpError("invalid_request", `a ${t.summary.kind} thread cannot be closed or removed`);
    return t;
  }

  private checkThread(id: string): ThreadRuntime {
    const t = this.threads.get(id);
    if (!t) throw new HttpError("not_found", `thread ${id}`);
    return t;
  }

  /** Live MemoryEvents of this wolf: no replay, no ids, no [DONE]; open until the client goes (or the server closes). */
  private memoryStream(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });
    const unsubscribe = this.memoryBus?.subscribe((ev) => {
      // A client that stopped reading must not grow our memory: drop it.
      if (res.writableLength > MEMORY_STREAM_MAX_BUFFER) return void res.destroy();
      res.write(`data: ${JSON.stringify(ev)}\n\n`);
    });
    res.write(": connected\n\n"); // flushes headers; once the client has them it is subscribed
    const ka = setInterval(() => res.write(": ka\n\n"), MEMORY_KEEPALIVE_MS);
    ka.unref();
    const gone = () => {
      clearInterval(ka);
      unsubscribe?.();
    };
    req.on("close", gone);
    res.on("close", gone);
  }

  /**
   * Wolf activity (thread status + card changes). Fresh connection: a baseline of the current state, then live. With a
   * cursor: the buffered events after it, or `resync` + baseline when the buffer cannot cover it. Open until the client goes.
   */
  private activityStream(req: IncomingMessage, res: ServerResponse, url: URL): void {
    const raw = req.headers["last-event-id"] ?? url.searchParams.get("from");
    const rawStr = (Array.isArray(raw) ? raw[0] : raw)?.trim();
    // A cursor is `<boot>:<seq>`. Absent: fresh. Anything else (other boot, malformed) is stale.
    let from: number | "stale" | undefined;
    if (rawStr) {
      const m = /^([0-9a-f]+):(\d+)$/.exec(rawStr);
      from = m && m[1] === this.boot ? Number(m[2]) : "stale";
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });
    const frame = (ev: WolfEvent) => {
      if (res.destroyed || res.writableEnded) return;
      if (res.writableLength > MEMORY_STREAM_MAX_BUFFER) return void res.destroy();
      res.write(`id: ${this.boot}:${ev.id}\ndata: ${JSON.stringify(ev)}\n\n`);
    };
    // Baseline events carry the current cursor as their id: resuming from one is gap-free.
    const baseline = (): WolfEvent[] => {
      const id = this.wolfSeq;
      const at = new Date().toISOString();
      return [
        ...[...this.threads.values()].map((t): WolfEvent => ({ type: "thread-status", id, wolf: this.name, at, threadId: t.summary.id, status: t.status() })),
        ...[...this.threads.values()].flatMap((t) => t.cards.pendingAll()).map((card): WolfEvent => ({ type: "card-pending", id, wolf: this.name, at, card })),
      ];
    };
    const firstId = this.wolfBuffer[0]?.id;
    let replay: WolfEvent[];
    if (from === undefined) replay = baseline();
    else {
      const cursor = from === "stale" ? undefined : from;
      const stale = cursor === undefined || cursor > this.wolfSeq || (firstId === undefined ? cursor < this.wolfSeq : cursor < firstId - 1);
      replay = stale
        ? [{ type: "resync", id: this.wolfSeq, wolf: this.name, at: new Date().toISOString() }, ...baseline()]
        : this.wolfBuffer.filter((e) => e.id > cursor);
    }
    for (const ev of replay) frame(ev);
    // Subscribed in the same tick as the replay was written: no event falls between.
    this.wolfSubs.add(frame);
    res.write(": connected\n\n");
    const gone = () => {
      clearInterval(ka);
      this.wolfSubs.delete(frame);
    };
    const ka = setInterval(() => (res.destroyed || res.writableEnded ? gone() : res.write(": ka\n\n")), MEMORY_KEEPALIVE_MS);
    ka.unref();
    req.on("close", gone);
    res.on("close", gone);
  }
}

/** The wolf a create names: the body's `wolf` (v1), else the `wolf` query. */
function wolfOfCreate(raw: unknown, url: URL): string | null {
  const named = raw && typeof raw === "object" ? (raw as { wolf?: unknown }).wolf : undefined;
  return typeof named === "string" ? named : url.searchParams.get("wolf");
}

function firstLine(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 200);
}

const DRAIN_MAX_BYTES = 4 * ATTACHMENT_MAX_BYTES;

/** Discard what is left of a refused request body so the client finishes writing and reads our error; destroy past a bound. */
function drainBounded(req: IncomingMessage, already = 0): void {
  let n = already;
  req.on("data", (c: Buffer) => {
    n += c.length;
    if (n > DRAIN_MAX_BYTES) req.destroy();
  });
  req.on("error", () => {});
  req.resume();
}

/**
 * Read a raw body, failing once it exceeds `max` bytes. The request is not destroyed: the handler drains the rest
 * (see HttpError.drain) so the error response still reaches the client.
 */
function readBytes(req: IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let n = 0;
    const done = (fn: () => void) => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      fn();
    };
    const onData = (c: Buffer) => {
      n += c.length;
      if (n > max) {
        done(() => reject(new HttpError("invalid_request", `attachment too large (limit ${max} bytes)`, n)));
      } else chunks.push(c);
    };
    const onEnd = () => done(() => resolve(Buffer.concat(chunks)));
    const onError = (e: Error) => done(() => reject(e));
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return undefined;
  }
}
