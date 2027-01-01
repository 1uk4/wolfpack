/**
 * WolfServer: serves the /v1 protocol for ONE wolf on 127.0.0.1, over many engine conversations: its home thread plus
 * feature threads. Each thread is a ThreadRuntime (thread.ts) holding its own running slot, buffers, subscribers, card
 * tracker and watch; routes look the thread up.
 * Mirrors the StubServer's semantics (packages/protocol/src/testing/stub/server.ts); the contract suite is the definition
 * of correct.
 *
 * Architecture:
 * - One watcher per thread (see thread.ts for the pump). The wolf-wide activity stream (thread-status, card events
 *   of every thread) has its own id space and bounded replay buffer here.
 * - Feature threads are persisted in `<den>/wolfd/threads.json` and re-attached at startup.
 * Limits: a queued follow-up cannot be dropped by abort (the engine owns the queue).
 */
import { kbMirrorStatus } from "./adapters/kb-domains-root.js";
import { createServer } from "node:http";
import { pluginCatalog } from "@wolfpack/engine/plugins";
import { allRouteDefs } from "./routes/index.js";
import { Router } from "./routes/router.js";
import { memory } from "./adapters/memory.js";
import { hub as hubPort } from "./adapters/hub.js";
import { postStartRejectionCount } from "@wolfpack/engine/crash-guard";
import { HttpError } from "./http-error.js";
import { ActivityTap } from "./activity/activity-tap.js";
import { workspace } from "./adapters/workspace.js";
import { ThreadRuntime, type WolfEventDraft } from "./threads/thread.js";
import type { BranchIndex, ChangeTracker } from "./ports/workspace.js";
import type { Children } from "./children/children.js";
import { loadHomeSettings } from "./threads/threads.js";
import type { WolfServerOptions } from "./lifecycle/options.js";
import { ThreadRegistry } from "./threads/thread-registry.js";
import { GraduationHost } from "./graduation/graduation-ops.js";
import { Lifecycle } from "./lifecycle/lifecycle.js";
import { WorkspaceWiring } from "./workspace/workspace-wiring.js";
import { WolfEvents } from "./activity/wolf-events.js";
import { MemoryHost } from "./memory/memory-ops.js";
import { FocusOps } from "./focus/focus-ops.js";
import { SettingsOps } from "./lifecycle/settings-ops.js";
import { LoopThreads } from "./loops/loop-thread.js";
import { WolfDrain } from "./lifecycle/wolf-drain.js";
import { FeatureHandoff } from "./threads/feature-handoff.js";
import { ClassifierOps } from "./focus/classifier-ops.js";
import { wireChildren } from "./children/child-host.js";
import { buildContext } from "./context/context-wiring.js";
import { createHandoffRows } from "./cards/handoff-rows.js";
import { createMessageRows } from "./wolf-messages/message-rows.js";
import { createFocusStore } from "./adapters/focus-store.js";
const { InvalidCursorError } = memory();
const { baseHealth, stampedVersion } = hubPort();

/** Release version: VERSION next to the bundle (the desktop app's <runtime>/wolfd/VERSION), else packages/wolfd/VERSION (`pnpm runtime:update` stamp), else the release tarball root VERSION (src/wolfd and dist/wolfd sit four levels below it), else <package.json>-dev. */
export const WOLFD_VERSION_STAMPS = [
  new URL("./VERSION", import.meta.url),
  new URL("../../VERSION", import.meta.url),
  new URL("../../../../VERSION", import.meta.url),
  new URL("../VERSION", import.meta.url), // install bundle: wolfd/wolfd.mjs, stamp at the bundle top
];
const WOLFD_VERSION = stampedVersion(WOLFD_VERSION_STAMPS, new URL("../../package.json", import.meta.url), { component: "wolfd" });

export class WolfServer {
  /** Every thread this wolf serves, home first (the registry's map; tests read it). */
  readonly threads: Map<string, ThreadRuntime>;
  private readonly registry: ThreadRegistry;
  private readonly grad: GraduationHost;
  private readonly life: Lifecycle;
  private readonly ws: WorkspaceWiring;
  private readonly subagents: Children | undefined;

  constructor(opts: WolfServerOptions) {
    // Order matters. registry, grad and handoff reach cls, life and this.subagents only through arrow thunks,
    // which run after construction. Never call those thunks here, or a const is read before it is set.
    const { name } = opts;
    const homeId = `${name}/home`;
    const threads = new Map<string, ThreadRuntime>();
    const settleMs = opts.settleTimeoutMs ?? 5000;
    const focusStore = createFocusStore(opts.den);
    const tap = opts.activity
      ? new ActivityTap(
          opts.activity,
          (id) => threads.get(id)?.threadSummary(),
          undefined,
          (id) => threads.get(id)?.waitingCount ?? 0,
          (id) => focusStore.get(id)?.workspace || undefined,
        )
      : undefined;
    tap?.startWolfBeat(name);
    // Settled sub-agents with no thread yet. Read lazily: the registry is built below.
    const dormant = (): ReadonlyMap<string, { closed: boolean }> => registry.childSet?.dormant ?? new Map();
    const events = new WolfEvents({ name, threads, tap, dormant });
    const emit = (d: WolfEventDraft) => events.emit(d);
    const mem = new MemoryHost({ name, opts });
    const ws = new WorkspaceWiring({
      name,
      opts,
      threads,
      dormant,
      boot: events.boot,
      subagents: () => this.subagents,
      recordOf: (id) => registry.recordOf(id),
      records: () => registry.childSet?.records ?? [],
      locate: (t) => registry.locate(t),
    });
    const gitInfo = new (workspace().GitInfo)(opts.gitCacheMs ?? 5000);
    const registry: ThreadRegistry = new ThreadRegistry({
      name,
      opts,
      threads,
      homeId,
      settleMs,
      closing: () => life.isClosing(),
      emit,
      tap,
      focusStore,
      subagents: () => this.subagents,
      classifier: () => cls.classifier,
      classifyAfterTurn: (t) => cls.classifyAfterTurn(t),
      gitInfo,
      ws,
    });
    const focus = new FocusOps({ name, opts, threads, dormant, emit, focusStore });
    const settings = new SettingsOps({ name, opts });
    const grad = new GraduationHost({
      name,
      opts,
      focusStore,
      threads,
      emit,
      subagents: () => this.subagents,
      closeChildrenOf: (id) => registry.closeChildrenOf(id),
      classifier: () => cls.classifier,
      dropChangeSets: (ids) => ws.dropChangeSets(ids),
    });
    const handoff = new FeatureHandoff({ name, opts, threads, homeId, emit, focusStore, subagents: () => this.subagents, registry, grad, focus, settings, ws });
    const drain: WolfDrain | undefined = opts.drain
      ? new WolfDrain({
          name,
          gate: opts.drain,
          threads,
          children: () => registry.childSet,
          loops: () => loops,
          merging: () => this.subagents?.merging() ?? [],
        })
      : undefined;
    const loops: LoopThreads = new LoopThreads({
      draining: () => !!drain?.draining,
      name,
      opts,
      threads,
      homeId,
      registry,
      focusStore,
      emit,
      close: (t, reason) => void grad.markClosed(t, reason),
      effectiveModel: (t, stored) => settings.effectiveModelView(t, stored),
    });
    const cls: ClassifierOps = new ClassifierOps({ opts, threads, focus, handoff, focusStore });
    this.subagents = wireChildren({
      name,
      opts,
      settleMs,
      focusStore,
      threads,
      emit,
      registry,
      classifier: () => cls.classifier,
      ws,
      handoff,
      holdsStart: (id) => !!drain?.holdsStart(id),
      parked: (id) => !!drain?.parked(id),
    });
    handoff.installBridges();
    registry.makeThread(
      { id: homeId, wolf: name, kind: "home", title: "Home", ...(opts.den ? { settings: loadHomeSettings(opts.den) } : {}) },
      opts.conversation,
    );
    const checkWolf = (n: string): void => {
      if (n !== name) throw new HttpError("not_found", `wolf ${n}`);
    };
    const messageRows = createMessageRows({
      den: opts.den,
      wolf: name,
      hub: () => hubPort().work(opts.work ?? {}, 8000, name),
      home: () => registry.home,
      onError: (e) => opts.onError?.(e),
    });
    const handoffRows = createHandoffRows({
      den: opts.den,
      homeId,
      home: () => registry.home,
      opener: () => opts.threadBridge!.host!,
      refusal: (workId, item) => opts.threadBridge!.refusal?.(workId, item),
      opened: (workId, message) => tap?.onToolEnd(homeId, "thread_open", { workId }, message, false),
      onError: (e) => opts.onError?.(e),
    });
    if (opts.threadBridge) {
      opts.threadBridge.messages = messageRows;
      opts.threadBridge.handoffs = handoffRows;
    }
    const svc = buildContext({
      focusStore,
      settings,
      name,
      host: opts.host ?? "local",
      opts,
      threads,
      subagents: this.subagents,
      gitInfo,
      events,
      registry,
      focus,
      grad,
      handoff,
      loops,
      drain,
      cls,
      mem,
      ws,
      checkWolf,
      handoffRows,
    });
    svc.wolfInbox.onDecided(messageRows.decided);
    const router = new Router({
      defs: allRouteDefs({ ...(opts.env ? { env: opts.env } : {}), ...(opts.keysFetch ? { keysFetch: opts.keysFetch } : {}) }),
      svc,
      checkWolf,
      unixSocket: () => typeof http.address() === "string",
      health: () => ({
        ...baseHealth("wolfd", life.lagMonitor(), WOLFD_VERSION),
        wolf: name,
        postStartRejections: postStartRejectionCount(),
        ...(opts.kbRoot ? { kb: kbMirrorStatus(opts.kbRoot) } : {}),
        ...(tap ? { threads: focus.presenceThreads(tap) } : {}),
        ...(pluginCatalog().length ? { providers: pluginCatalog() } : {}),
      }),
      mapError: (e) => (e instanceof InvalidCursorError ? new HttpError("invalid_request", e.message) : undefined),
    });
    const http = createServer((req, res) => {
      // The pid rides a header, not the strict v1 health body: workerd finds an adopted wolfd's process tree with it.
      if (req.url === "/healthz") res.setHeader("x-wolfd-pid", String(process.pid));
      router.serve(req, res);
    });
    // Explicit, never 0 (disabled): a stalled upload must not hold a socket forever. SSE streams are unaffected (the request is complete).
    http.headersTimeout = 30_000;
    http.requestTimeout = 120_000;
    // life is built after the router: health() and closing() read it lazily, at request time.
    const life = new Lifecycle({
      focusStore,
      settings,
      name,
      opts,
      threads,
      homeId,
      http,
      tap,
      registry,
      focus,
      grad,
      loops,
      mem,
      ws,
      subagents: () => this.subagents,
      restoreRows: () => messageRows.restore(),
      restoreHandoffs: () => void (opts.threadBridge && handoffRows.restore()),
      closeRows: () => {
        handoffRows.close();
        messageRows.close();
      },
      cutOffChildren: (id) => this.subagents?.cutOff(id) ?? [],
      recoverChildren: async () => {
        registry.markRestored();
        await this.subagents?.recover();
      },
    });
    // Construction order: registry (owns ChildSet, ChildLedger) -> manager (createChildren, so makeThread's watchShips thunk sees it) ->
    // home thread -> life. Boot then attaches the parents, and only then calls recoverChildren.
    this.threads = threads;
    this.registry = registry;
    this.grad = grad;
    this.life = life;
    this.ws = ws;
  }

  get url(): string {
    return this.life.url;
  }

  /** Live change sets (edit journal, watcher, snapshots under <den>/changes). Read by the Workspace API: listSets, getSet, on("change"). */
  get changes(): ChangeTracker | undefined {
    return this.ws.changes;
  }

  /** Branch tree of the workspace (worktrees, stats, health). Lazy: no git runs until tree() is called. */
  get branches(): BranchIndex | undefined {
    return this.ws.branches;
  }

  /** The home thread (tests read it). */
  get home(): ThreadRuntime {
    return this.registry.home;
  }

  /** Attach every thread's watcher (home, then the persisted feature threads) and start pumping. Call before listen(). */
  attach(): Promise<void> {
    return this.life.attach();
  }

  listen(port = 0): Promise<string> {
    return this.life.listen(port);
  }

  /** Listen on a unix socket (dir 0700; stale file removed, live one refused). Returns `unix:<path>`. */
  listenSocket(path: string): Promise<string> {
    return this.life.listenSocket(path);
  }

  close(): Promise<void> {
    return this.life.close();
  }

  /** Close the feature threads of these work items (a graduation happened). Returns the thread ids closed. */
  closeFeatureThreads(workItemIds: string[], reason?: string): string[] {
    return this.grad.closeFeatureThreads(workItemIds, reason);
  }

  /** Why the feature thread bound to this work item is busy (a turn or live sub-agents), or undefined. */
  threadRunningReason(workItemId: string, exceptConversation?: number): string | undefined {
    return this.grad.threadRunningReason(workItemId, exceptConversation);
  }
}
