/**
 * startWolf: boot ONE wolf process serving /v1 on 127.0.0.1.
 *
 * Sequence: load wolf.yaml -> sandbox redirect -> resolve the main-tier model (WOLFPACK_MODELS_FILE / models.json beside the wolf /
 * pack config) -> wolf.yaml `extensions` via the harness loader
 * (on the redirected den/env) -> open the engine store at `<den>/session.sqlite` (backup on) ->
 * root conversation (= the home thread; feature threads are further ownerless conversations) -> bring its agent state in line with config + project context ->
 * attach the server's watcher -> engine.resume() -> listen.
 *
 * Listener precedence here (library): socket option > port option > serve.port > ephemeral TCP. (The wolfd bin
 * resolves flags + config into these options; see bin/wolfd.ts.)
 * Agent state is only rewritten when it differs from what config + context say (configure appends a history entry).
 * The context is composed at boot and again at the start of a turn when the workspace's hub instructions changed revision
 * (WorkspaceInstructions.refresh in WolfServer's beforeSubmit, with the pack skills, which also refresh on their own event); see workspace/hub-refresh.ts for which turn gets the new text.
 * Tiers: each thread has a saved model tier (main/smart/fast; composer controls, see threads.ts). A thread's conversation is
 * configured with its tier's model at boot/resume (reconcile) and on a tier change (ThreadConversations.setTier).
 */
import { workspace } from "./adapters/workspace.js";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { homedir } from "node:os";
import { fenceRoot, safeReadRoots } from "@wolfpack/engine/tools/fence.js";
import { frameProblem, frameWriteProblem, framesRoot } from "./context/frames.js";
import type { Models } from "@earendil-works/pi-ai/models";
import type { Extension } from "@earendil-works/pi-durable";
import {
  effectiveConsolidationInterval,
  applyWolfMemoryModel,
  applyWolfTierOverrides,
  assertSandboxed,
  loadModelTable,
  regenerateWolfModelsFile,
  type ModelTable,
  loadWolfConfig,
  resolveWolfModel,
  type WolfConfig,
} from "@wolfpack/engine";
import {
  createObjectsExtension,
  openWolfEngine,
  createCardGuardExtension,
  type ConfigureOptions,
  type EngineConversation,
  type ThinkingLevel,
  type WolfEngine,
} from "@wolfpack/engine/turn";
import { resolveToolNames, ReadOnlyTools, readOnlyToolsExcluding } from "@wolfpack/engine/tools";
import type { SubagentState, ThreadTier } from "@wolfpack/protocol";
import { runDir } from "@wolfpack/client/node";
import { ensureFolderWorkspace, hubWorkspaceId, loadWorkspaceSettings } from "@wolfpack/workspaces";
import { parse as parseYaml } from "yaml";
import { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
import { AskBridge, createAskExtension } from "../extensions/ask.js";
import { diagramProblem } from "../diagrams.js";
import { loadExtensions, reportLoad, withoutProvided } from "../loader.js";
import { composeProjectContext, listedSkills } from "./context/context.js";
import { WorkspaceInstructions } from "./workspace/workspace-instructions.js";
import { createRulesScope } from "./workspace/rules-scope.js";
import { createV1Client } from "@wolfpack/client";
import { loadPlugins } from "@wolfpack/engine/plugins";
import { createFocusStore } from "./adapters/focus-store.js";
import { buildWolfModels, storedProviderIds } from "@wolfpack/engine/models/registry.js";
import { WolfServer } from "./server.js";
import type { ThreadConversations } from "./lifecycle/options.js";
import { buildLoopDrafter } from "./loops/loop-draft.js";
import { buildClassifierModel } from "./focus/classifier-model.js";
import { ThreadBridge, createThreadToolsExtension } from "./threads/thread-tools.js";
import { kbMirrorStatus, resolveKbDomainsRoot } from "./adapters/kb-domains-root.js";
import { createKbToolsExtension } from "./hub/kb-tools.js";
import { SubagentBridge, createSubagentExtension } from "./children/child-tools.js";
import { ThreadReviewBridge, createThreadReviewExtension } from "./threads/thread-review-tool.js";
import { startLibrarianSweep, startSweepTimer } from "../sweep-host.js";
import type { SweepManager, SweepWorkerConfig } from "@wolfpack/kb-curate/sweep-runner/sweep-worker";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import { PackSkills } from "./workspace/pack-skills.js";
import { startHubRefresh } from "./workspace/hub-refresh.js";
import { PromptRefresh } from "./workspace/prompt-refresh.js";
import { patchProcessEnv, startSandbox, type RunningSandbox, type StartWorkServer } from "./workspace/sandbox.js";
import { hub } from "./adapters/hub.js";
import { connectionsHub, seal, toolAsksHub } from "./adapters/connections.js";
import { createAskFirst } from "./connections/ask-first.js";
import { createAskHost } from "./connections/ask-host.js";
import { denFolder } from "./connections/den-folder.js";
import { createHelperAccess, helperSocketPath } from "./connections/helper-access.js";
import { createHelperAsks } from "./connections/helper-asks.js";
import { createConnections, systemServices, type ConnectionsOptions } from "@wolfpack/connections";
import type { Network } from "@wolfpack/gateway";
import { createServiceToolsExtension, SERVICE_TOOL_NAMES } from "./connections/tools.js";
import { wolfToken } from "@wolfpack/client/node";
import { ActivityPublisher } from "./activity/activity-publisher.js";
import { kb } from "./adapters/kb.js";
import type { RunningHubKb } from "./ports/kb.js";
import { prepareSocketPath } from "./socket.js";
import { usage } from "./adapters/usage.js";
import type { PriceTable, UsageBackfillSource, UsageIngestCall } from "./ports/usage.js";
import { createWolfStamper } from "./activity/usage-stamp.js";
import { recordCommandsIn } from "@wolfpack/engine/tools/command-record.js";
import { endDeadCommands } from "@wolfpack/engine/tools/dead-commands.js";
import { startWatchdog, type WatchdogHandle } from "./watchdog/index.js";
import { makeKillNotifier } from "./watchdog/kill-notice.js";
import { threadIdOfConversation } from "@wolfpack/engine/tools/fence.js";
import { ThreadCosts } from "./threads/thread-cost.js";
import { effectiveThreadModel, providerRegistered, providersInUse, tierProviderMap } from "./threads/thread-model-resolve.js";
import { loadHomeSettings, loadThreadModel, loadThreads, setThreadWorkspace, settingsOfSaved } from "./threads/threads.js";

export interface StartWolfOptions {
  /** Path to wolf.yaml. */
  configPath: string;
  /** Restart hook for the settings API (bin/wolfd.ts passes it only when a supervisor will start wolfd again). */
  restart?: () => void;
  /** Overrides serve.port. 0 = ephemeral. */
  port?: number;
  /** Listen on this unix socket instead of TCP (wins over port). */
  socket?: string;
  env?: NodeJS.ProcessEnv;
  /** Upper bound of the AGENTS.md/CLAUDE.md walk. Default: os.homedir(). */
  home?: string;
  log?: (line: string) => void;
  /** @internal test seam: replaces the model registry derived from the transport (e.g. a scripted provider). */
  models?: Models;
  /** @internal test seam: replaces the model provider's per-conversation release (default: the registry's generic forget). */
  modelRelease?: (sessionId: string) => void;
  /** @internal test seam: replaces the focus classifier's model call (default: the fast tier through the engine, none under a scripted `models`). */
  classifierModel?: ConstructorParameters<typeof WolfServer>[0]["classifierModel"];
  /** @internal test seam: replaces the loop drafter's model call (default: the main tier through the engine, none under a scripted `models`). */
  loopDraft?: ConstructorParameters<typeof WolfServer>[0]["loopDraft"];
  /**
   * @internal test seam: extra engine extensions installed beside the configured tools (e.g. generation hooks).
   * Additive, except that one named like a configured wolf.yaml extension (`wolfpack-memory`) replaces it.
   * A function receives the wolf's effective den and env (sandbox redirect already applied) so extensions that
   * read them at construction see the sandbox, not the live roots.
   */
  extraExtensions?: readonly Extension[] | ((rt: ExtensionRuntime) => readonly Extension[]);
  services?: { connect?: ConnectionsOptions["connect"]; askPollMs?: number };
  /** @internal injected: how the sandbox's local Work server is started (default: hubd work-server child). */
  startWorkServer?: StartWorkServer;
  /** @internal test seam: replaces the librarian sweep's tick (see SweepWorkerConfig.sweepTick). */
  sweepTick?: SweepWorkerConfig["sweepTick"];
  /** @internal test seam: replaces the per-den usage ingest wolfd runs after a finished turn. */
  usageIngest?: (call: UsageIngestCall) => Promise<unknown>;
  /** @internal test seam: the ingest debounce (default 5000 ms). */
  usageIngestDebounceMs?: number;
  /** @internal test seam: where the backfill looks for this wolf's legacy sources (default: derived from the wolf's home). */
  usageBackfill?: UsageBackfillSource | false;
  /** The machine ledger dir. The wolfd bin passes defaultLedgerDir(); without it the ledger stays in <den>/usage-ledger, so nothing under $HOME is written. */
  usageLedgerDir?: string;
  /** The pack's price override (usage.prices); the wolfd bin reads it from WOLFPACK_USAGE_PRICES. */
  usagePriceOverride?: PriceTable;
  /** @internal test seam: runs before a handoff records the opener on a feature thread; a throw fails only that save. */
  beforeOpenerSave?: (threadId: string) => void | Promise<void>;
  serviceNetwork?: Network;
}

export interface ExtensionRuntime {
  config: WolfConfig;
  den: string;
  env: NodeJS.ProcessEnv;
  sandbox?: RunningSandbox;
  /** Register a card-raising tool with this wolf's card guard (pass to adaptToDurable as `onCardTool`). */
  onCardTool: (name: string) => void;
}

export interface RunningWolf {
  url: string;
  config: WolfConfig;
  engine: WolfEngine;
  server: WolfServer;
  conversation: EngineConversation;
  /** The KB roots the server was given (KB_BASE + KB_OPS of the effective env); unset when the wolf has none. */
  kbRoots?: KbRoots;
  /** Set when wolf.yaml has `sandbox`: the redirect in force and the local Work server behind WORK_ENDPOINT. */
  sandbox?: RunningSandbox;
  /** Set when WOLFPACK_HUB_KB=1: the hub KB mirror sync + contribution feeder. */
  hubKb?: RunningHubKb;
  close(): Promise<void>;
  renewing?(): boolean;
  renewalsSaved?(): Promise<void>;
}

/** Longest a close waits, counted from its start, for leftover reaps still listing; the forced exit in bin/wolfd.ts comes at 10 s. */
const REAP_WAIT_MS = 4_000;

/** Set by the supervisor that starts wolfd again after an exit (workerd's supervisor sets it; systemd's INVOCATION_ID also counts). */
export function isSupervised(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!env.WOLFPACK_SUPERVISED || !!env.INVOCATION_ID;
}

export async function startWolf(opts: StartWolfOptions): Promise<RunningWolf> {
  const env = opts.env ?? process.env;
  const log = opts.log ?? (() => {});
  const loaded = loadWolfConfig(opts.configPath);
  for (const w of loaded.warnings) log(`warning: ${w}`);

  // Sandbox first: it decides the den every later step opens. Refuses to start (before any store is touched) if
  // the dev root is not a snapshot or anything outward still resolves outside it.
  let sandbox: RunningSandbox | undefined;
  let config = loaded.config;
  if (config.sandbox) {
    sandbox = await startSandbox(config.sandbox.root, {
      ...(opts.startWorkServer ? { startWorkServer: opts.startWorkServer } : {}),
      librarian: config.memory.librarian,
      wolf: config.identity.name,
    });
    config = { ...config, den: sandbox.resolved.den };
    log(`sandbox: den=${config.den} KB_OPS=${sandbox.resolved.kbOps} WORK_ENDPOINT=${sandbox.resolved.workEndpoint}`);
  }
  // Extensions get the sandbox env through ExtensionRuntime/context.env. Only when the caller uses the process's
  // own env is process.env also patched, as a fallback for code that reads it directly (restored on close).
  // One sandboxed wolf per process (startSandbox enforces it).
  // The den env always comes from the config: a sandbox's redirect, else the wolf's own den. An inherited WOLF_DEN
  // (a stale launcher env) must never win: engine usage logs and memory pools read it.
  // Hub-backed KB (opt-in WOLFPACK_HUB_KB=1, VPS wolves): KB_BASE = the hub-synced mirror in the wolf's home, KB_OPS = its local inbox root.
  const hubKb = kb().hubKbFromEnv(config, env);
  const denEnv: Record<string, string> = {
    ...(sandbox ? sandbox.env : {}),
    ...(hubKb ? { KB_BASE: env.KB_BASE || hubKb.mirrorDir, KB_OPS: env.KB_OPS || hubKb.kbOps } : {}),
    WOLF_DEN: config.den,
    WOLF_NAME: config.identity.name,
    // The wolf's subscriptions, overriding any inherited value: memory promote maps every contribution's domain_hint into this list.
    WOLF_DOMAINS: config.identity.domains.join(","),
  };
  const restoreEnv = !opts.env ? patchProcessEnv(denEnv) : () => {};
  try {
    const running = await startConfigured(opts, config, { ...env, ...denEnv }, log, sandbox, restoreEnv);
    if (!hubKb) return running;
    let hub: RunningHubKb;
    try {
      hub = kb().startHubKb(hubKb, config, env, log);
    } catch (e) {
      await running.close().catch(() => {});
      throw e;
    }
    const close = running.close;
    return {
      ...running,
      hubKb: hub,
      close: async () => {
        hub.stop();
        await close();
      },
    };
  } catch (e) {
    restoreEnv();
    await sandbox?.close().catch(() => {});
    throw e;
  }
}

async function startConfigured(
  opts: StartWolfOptions,
  config: WolfConfig,
  env: NodeJS.ProcessEnv,
  log: (line: string) => void,
  sandbox: RunningSandbox | undefined,
  restoreEnv: () => void,
): Promise<RunningWolf> {
  if (config.sandbox)
    assertSandboxed(config.sandbox.root, {
      den: config.den,
      ...(sandbox
        ? { kbOps: sandbox.resolved.kbOps, kbDenLocal: sandbox.resolved.kbDenLocal, kbBase: env.KB_BASE, workEndpoint: sandbox.resolved.workEndpoint }
        : {}),
    });

  // Provider plug-ins (wolf.yaml `plugins:`) register before the model table is resolved, so a plug-in provider is a valid tier choice. A failing one stops startup.
  if (config.plugins?.length) log(`plugins: loaded ${(await loadPlugins({ enabled: config.plugins, env })).join(", ")}`);

  // wolf.yaml `models:` is the source of truth for a wolfd wolf's models.json: regenerate it (only if changed) before
  // reading it. A handed-over WOLFPACK_MODELS_FILE wins and is never rewritten; no `models:` block leaves the file alone.
  if (env.WOLFPACK_MODELS_FILE) {
    log(`models: WOLFPACK_MODELS_FILE set, ${env.WOLFPACK_MODELS_FILE} not regenerated`);
  } else {
    try {
      const r = regenerateWolfModelsFile({ wolfYaml: config.file, models: config.capability.models });
      if (r.status === "written" && r.replaced) log(`models: ${r.path} differed from wolf.yaml models:, regenerated from wolf.yaml`);
      else if (r.status === "written") log(`models: generated ${r.path} from wolf.yaml models:`);
      else if (r.status === "unchanged") log(`models: ${r.path} already matches wolf.yaml models:, left as is`);
      else if (r.status === "no-models-block") log(`models: wolf.yaml has no models: block, ${r.path} not regenerated`);
      else log(`models: could not tell whether this wolf is local or on a VPS, ${r.path} not regenerated`);
    } catch (e) {
      log(`warning: could not regenerate models.json from wolf.yaml models: ${(e as Error).message}`);
    }
  }
  const { table: fileTable } = loadModelTable({ env, wolfYaml: config.file });
  // The wolf's table: models file + wolf.yaml `tiers:`. Handed to extensions so memory's engine steps use the same models.
  const table = applyWolfTierOverrides(fileTable, config);
  const model = resolveWolfModel(config, "main", table);
  const { extensions: toolExtensions, tools } = resolveToolNames(config.capability.tools);
  const cardGuard = createCardGuardExtension();
  const extra =
    typeof opts.extraExtensions === "function"
      ? opts.extraExtensions({ config, den: config.den, env, onCardTool: cardGuard.register, ...(sandbox ? { sandbox } : {}) })
      : (opts.extraExtensions ?? []);
  // The wolf's configured extensions, through the same loader the extension host uses. This runs AFTER the sandbox
  // redirect (config.den and env are the sandbox's) and the assertSandboxed gate above, so the extensions' own
  // fail-closed gates (memoryGate) see the effective den/env.
  // A librarian wolf's sweep (the kb_sweep_status tool + the timer below), built from the same KB roots the memory extension
  // uses: KB_BASE/KB_OPS from the effective env (a sandbox KB copy), den-local state under the wolf's den.
  const kbRoots = kbRootsFor(config, env);
  // Memory's engine steps (and the sweep) read the table with wolf.yaml memory.model applied; the chat keeps `table`.
  const memoryTable = applyWolfMemoryModel(table, config, log);
  const sweep = config.memory.librarian ? librarianSweepFor(config, env, memoryTable, log, opts.sweepTick) : undefined;
  const loaded = await loadConfiguredExtensions(config, env, memoryTable, extra, log, sweep, cardGuard.register);
  // The frames dir: the visualizer's cwd (profile `cwd: ../frames`), so the write fence keeps its write/edit inside it.
  mkdirSync(framesRoot(dirname(config.file)), { recursive: true });
  // Its reads are fenced too: the repo it works in, the KB mirror and the frames dir. A frame can navigate to an outside
  // URL, so what the visualizer can read must not include keys or config. A root that would widen to the wolf home or $HOME is dropped.
  // Computed once for the read fence and the kb tools. An empty KB_BASE is treated as unset.
  const kbDomains = resolveKbDomainsRoot(env, opts.home, homedir());
  if (kbMirrorStatus(kbDomains).domains === 0)
    log(`warning: at start-up the KB domains root ${kbDomains} is missing or has no domains; kb tools will find no local entries`);
  const unreadable = [dirname(config.file), homedir(), join(homedir(), ".wolfpack"), ...(opts.home ? [opts.home, join(opts.home, ".wolfpack")] : [])];
  fenceRoot(framesRoot(dirname(config.file)), [], {
    rule: frameWriteProblem,
    readRoots: safeReadRoots([config.capability.workspace, kbDomains], unreadable, (r) =>
      log(`warning: visualizer read root ${r} not allowed (it would include the wolf home or $HOME)`),
    ),
  });
  const askBridge = new AskBridge();
  const ask = adaptToDurable(createAskExtension(askBridge, { diagramCheck: (id) => diagramProblem(config.den, id, env) }), {
    wolfDen: config.den,
    wolfName: config.identity.name,
    onCardTool: cardGuard.register,
  });
  // The card guard ends a whole round that contains a card-raising call (see engine/cards.ts). Tools adapted through
  // adaptToDurable register themselves via onCardTool; native pi-durable extensions that bypass the adapter must pass
  // their card tools explicitly (createCardGuardExtension([...names]) / cardGuard.register).
  // The spawn tools (subagent, subagent_message, subagents_list, subagent_stop): offered to home and feature threads only;
  // a child's conversation is configured with an explicit tool list that leaves them out.
  const subagentBridge = new SubagentBridge();
  const threadBridge = new ThreadBridge();
  const threadExtension = createThreadToolsExtension(threadBridge, {
    wolfDen: config.den,
    wolfName: config.identity.name,
    domains: config.identity.domains,
    onCardTool: cardGuard.register,
  });
  const slotRunDir = opts.home ? join(opts.home, ".wolfpack", "run") : runDir(env);
  const subagentExtensions = createSubagentExtension(subagentBridge, { wolfDen: config.den, wolfName: config.identity.name, onCardTool: cardGuard.register });
  const threadReviewBridge = new ThreadReviewBridge();
  const threadReviewExt = createThreadReviewExtension(threadReviewBridge, {
    wolfDen: config.den,
    wolfName: config.identity.name,
    onCardTool: cardGuard.register,
    work: () => ({ endpoint: env.WORK_ENDPOINT, token: wolfToken(env)?.token, perWolf: wolfToken(env)?.perWolf }),
  });
  // ls/grep/find/guarded_bash are always installed so subagent profiles can list them; the home and feature threads
  // only get them when wolf.yaml `tools:` names "readonly" (the terminal pi does not enable them by default either).
  // A tool another extension already defines keeps that definition.
  const readonlyOptIn = config.capability.tools.includes("readonly");
  const others = [
    ...toolExtensions.filter((e) => e !== ReadOnlyTools),
    createObjectsExtension(config.den, {
      wolf: config.identity.name,
      check: (p) => frameProblem(dirname(config.file), p),
      taskBound: (cid) => Boolean(createFocusStore(config.den).ofConversation(cid)?.itemId),
    }),
    ask,
    cardGuard.extension,
    createKbToolsExtension(kbDomains, {
      wolfDen: config.den,
      wolfName: config.identity.name,
      domains: config.identity.domains,
      onCardTool: cardGuard.register,
      ...(env.WOLFPACK_HUB_URL && env.WOLFPACK_HUB_TOKEN ? { hub: { url: env.WOLFPACK_HUB_URL, token: env.WOLFPACK_HUB_TOKEN } } : {}),
    }),
    ...subagentExtensions,
    threadExtension,
    threadReviewExt,
    ...loaded,
    ...extra,
  ];
  const taken = new Set(others.flatMap((e) => (e.tools ?? []).map((t) => t.name)));
  const readonlyExt = readOnlyToolsExcluding(taken, (m) => log(`warning: ${m}`));
  const ownReadonly = new Set((readonlyExt?.tools ?? []).map((t) => t.name));
  const extensions = [...(readonlyExt ? [readonlyExt] : []), ...others];
  // workspace.yaml (adapter.config, adapter kind) with the wolf.yaml fallback; read once, so each warning is logged once per load.
  const wsSettings = loadWorkspaceSettings({
    workspaceDir: config.capability.workspace,
    wolfHome: dirname(config.file),
    wolfConfig: readWorkspacesConfig(config.file),
  });
  // A folder workspace (ADR 0119 §5) works in its own folder under the wolf root, created here on first use.
  const folderId = wsSettings.cwd ? basename(wsSettings.cwd) : undefined;
  const cwd = wsSettings.cwd && folderId ? ensureFolderWorkspace(dirname(config.file), folderId).path : config.capability.workspace;
  // `prompts?.` is defensive: a stale engine dist predates the field and would crash wolfd boot.
  // Hub-held workspace instructions and standards (ADR 0119): fetched at boot (short timeout), refreshed at each owner turn.
  const hubTarget = hub().targetFrom(env, { endpoint: env.WORK_ENDPOINT, token: wolfToken(env)?.token });
  // Not in a sandbox: its empty den would register a new key in place of the live wolf's.
  const serviceHub = hubTarget && !config.sandbox ? connectionsHub(hubTarget, config.identity.name) : undefined;
  const connections = serviceHub
    ? createConnections({
        folder: denFolder(config.den),
        wolf: config.identity.name,
        hub: serviceHub,
        rules: serviceHub,
        seal,
        log,
        ...systemServices(opts.serviceNetwork),
        ...(opts.services?.connect ? { connect: opts.services.connect } : {}),
      })
    : undefined;
  let opened: { engine: WolfEngine; home?: string; threads?: WolfServer["threads"] } | undefined;
  const asks =
    hubTarget && connections
      ? createAskHost({
          den: config.den,
          wolf: config.identity.name,
          hub: toolAsksHub(hubTarget, config.identity.name),
          connections,
          threads: () => opened?.threads,
          log,
          pollMs: opts.services?.askPollMs,
        })
      : undefined;
  const helper = createHelperAccess({ socketPath: helperSocketPath() });
  const helperAsks = asks
    ? createHelperAsks({ den: config.den, wolf: config.identity.name, helper, threads: () => opened?.threads, log, pollMs: opts.services?.askPollMs })
    : undefined;
  if (serviceHub && connections && asks && helperAsks)
    extensions.push(
      adaptToDurable(
        createServiceToolsExtension({
          wolf: config.identity.name,
          services: connections,
          askFirst: createAskFirst({ den: config.den, asks, connections, log }),
          helper,
          helperAsks,
          hub: serviceHub,
          homeConversationId: () => opened?.home,
          compactions: async (id) => {
            const stats = await (await opened?.engine.conversations.get(String(id)))?.contextStats();
            return stats && !stats.compacting ? stats.compactions.count : undefined;
          },
          log,
        }),
        { wolfDen: config.den, wolfName: config.identity.name },
      ),
    );
  // The hub's workspace id: workspace.yaml `name` (what `workspace push` registers), else the folder id or directory name; a provisioned wolf's wolf.yaml `workspaces:`.
  const { id: wsId, from: wsIdFrom } = hubWorkspaceId({
    settings: wsSettings,
    workspaceDir: config.capability.workspace,
    wolfHome: dirname(config.file),
    workspaces: config.identity.domains,
    defaultDomain: config.memory.defaultDomain,
  });
  log(`workspace id ${wsId} (${wsIdFrom})`);
  const wi = hubTarget
    ? new WorkspaceInstructions({
        client: createV1Client({ baseUrl: hubTarget.url.replace(/\/$/, ""), token: hubTarget.token, client: "wolfd/1.0.0" }) as never,
        cacheDir: join(config.den, "cache", "instructions"),
        log,
      })
    : undefined;
  const packSkills = hubTarget
    ? new PackSkills({
        client: createV1Client({ baseUrl: hubTarget.url.replace(/\/$/, ""), token: hubTarget.token, client: "wolfd/1.0.0" }),
        den: config.den,
        log,
      })
    : undefined;
  const hubRefresh = await startHubRefresh({ wi, packSkills, wsId, hasHub: !!hubTarget, log });
  /** The root whose AGENTS.md the hub doc replaces: the home workspace, or for a sibling worktree its own git top. */
  const rootCache = new Map<string, string>();
  const rootFor = (at: string): string => {
    if (at === cwd || at.startsWith(cwd === "/" ? "/" : `${cwd}/`)) return cwd;
    const hit = rootCache.get(at);
    if (hit !== undefined) return hit;
    let root = at;
    // Outside a git checkout no git runs: the path itself is the root.
    if (workspace().insideGitCheckout(at))
      try {
        root = workspace().gitSync(at, ["rev-parse", "--show-toplevel"]) || at;
      } catch {
        /* not a git dir: the path itself */
      }
    rootCache.set(at, root);
    return root;
  };
  const rules = createRulesScope({
    hostId: wsId,
    hostDir: cwd,
    root: wsSettings.root,
    wolfHome: dirname(config.file),
    den: config.den,
    wolfName: config.identity.name,
    wi,
    watch: hubRefresh.watch,
  });
  const workspaceFor = (at: string) => {
    const snap = wi?.snapshot(wsId);
    // Where the instructions live: what the hub says; else a folder workspace is hub-held and a git workspace may use repo files.
    return {
      id: wsId,
      root: rootFor(at),
      source: (snap?.instructionsSource ?? (folderId ? "hub" : "repo")) as "hub" | "repo",
      ...(snap?.instructions ? { instructions: snap.instructions } : {}),
      ...rules.of(at),
      ...(snap?.stale ? { stale: true } : {}),
    };
  };
  const contextFor = (at: string) =>
    composeProjectContext({
      workspace: workspaceFor(at),
      name: config.identity.name,
      domains: config.identity.domains,
      cwd: at,
      den: config.den,
      home: opts.home,
      wolfHome: dirname(config.file),
      ...(config.identity.file ? { identityFile: config.identity.file } : {}),
      log,
      ...(config.prompts?.structuredOutput !== undefined ? { structuredOutput: config.prompts?.structuredOutput } : {}),
    });
  /** Every input of the prompt that can change while wolfd runs. Read it before composing, never after. */
  const promptKey = () => {
    const snap = wi?.snapshot(wsId);
    const skills = listedSkills(config.den).map((s) => [s.name, s.description, s.path]);
    return JSON.stringify([snap?.instructions, rules.key(hubRefresh.ids()), snap?.instructionsSource, skills]);
  };
  await rules.prepare(cwd);
  const composeAt = async (at: string) => (await rules.prepare(at), contextFor(at).instructions);
  const bootKey = promptKey();
  const context = contextFor(cwd);
  for (const w of wsSettings.warnings) log(`warning: ${w}`);

  // Refuse before touching the store: a second wolfd on a live wolf's den would double-open its sqlite.
  if (opts.socket) await prepareSocketPath(opts.socket);

  mkdirSync(config.den, { recursive: true });
  const wolfModels = opts.models
    ? { models: opts.models, dispose: () => {}, forget: () => {} }
    : buildWolfModels(table, { cwd, env, storedProviders: storedProviderIds(join(config.den, "session.sqlite")) });
  const engine = await openWolfEngine(join(config.den, "session.sqlite"), {
    ...(wolfModels.models ? { models: wolfModels.models } : {}),
    extensions,
    cwd,
    backup: true,
    ...(config.compaction ? { compaction: config.compaction } : {}),
    onReport: (e) => log(`engine report: ${e instanceof Error ? e.message : String(e)}`),
  });
  if (engine.backup) log(`backed up session store to ${engine.backup.dir}`);
  opened = { engine };

  try {
    const desired: ConfigureOptions = {
      model: { provider: model.provider, modelId: model.modelId },
      ...(model.thinking ? { thinkingLevel: model.thinking as ThinkingLevel } : {}),
      tools: withExtensionTools(tools, engine.toolNames()).filter((t) => readonlyOptIn || !ownReadonly.has(t)),
      cwd,
      instructions: context.instructions,
    };
    // A tier's model for configure. A tier the table lacks falls back to main (resolveWolfModel), so this never throws for main|smart|fast.
    const modelFor = (tier: ThreadTier): Pick<ConfigureOptions, "model" | "thinkingLevel"> => {
      const m = resolveWolfModel(config, tier, table);
      return { model: { provider: m.provider, modelId: m.modelId }, thinkingLevel: m.thinking ? (m.thinking as ThinkingLevel) : null };
    };
    const tierProviders = tierProviderMap((t) => resolveWolfModel(config, t, table));
    // The tier's model, or the thread's stored pick when it can run on the wolf's provider (effectiveThreadModel; else the tier's).
    const loggedFallbacks = new Set<string>();
    const modelForThread = (
      tier: ThreadTier,
      stored: { provider: string; id: string } | null | undefined,
    ): Pick<ConfigureOptions, "model" | "thinkingLevel"> => {
      const m = resolveWolfModel(config, tier, table);
      const r = effectiveThreadModel({
        stored,
        tier: { provider: m.provider, modelId: m.modelId, thinking: m.thinking },
        registered: providerRegistered(providersInUse(tierProviders)),
      });
      const key = `${tier}|${stored?.provider}/${stored?.id}`;
      if (r.fallback && !loggedFallbacks.has(key)) {
        log(`thread model ${stored?.provider}/${stored?.id} cannot run on ${m.provider}; using the ${tier} tier's ${m.modelId}`);
        loggedFallbacks.add(key);
      }
      if (!r.fallback) loggedFallbacks.delete(key);
      return { model: r.model, thinkingLevel: r.thinkingLevel as ThinkingLevel | null };
    };
    const withTier = (base: ConfigureOptions, tier: ThreadTier, stored?: { provider: string; id: string } | null): ConfigureOptions =>
      tier === "main" && !stored ? base : { ...base, ...modelForThread(tier, stored) };
    const homeSettings = loadHomeSettings(config.den);
    const homeTier = homeSettings.tier;
    const homeStored = loadThreadModel(config.den, "", true);
    const conversation = await engine.conversations.root(desired);
    opened.home = conversation.id;
    const forLoop = (o: ConfigureOptions): ConfigureOptions => ({ ...o, tools: o.tools?.filter((t) => !SERVICE_TOOL_NAMES.includes(t)) });
    // Best-effort cleanup: it must never fail startup or a thread open.
    const dropProviderSession = (conv: EngineConversation) => async () => {
      try {
        const sessionId = await engine.conversations.providerSessionId(conv.id);
        if (sessionId) (opts.modelRelease ?? wolfModels.forget)(sessionId);
      } catch (e) {
        log(`server error: could not drop the provider session of ${conv.id} after an instructions change: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    await reconcile(conversation, withTier(desired, homeTier, homeStored), dropProviderSession(conversation));
    const prompts = new PromptRefresh({ key: promptKey, compose: composeAt, desired, onChanged: (conv) => dropProviderSession(conv)() }, bootKey);
    prompts.mark(conversation, bootKey);

    const stallEnv = Number(env.WOLFPACK_STALL_TIMEOUT_MS);
    // Finished turns feed the usage ledger (nothing else does since wolfd replaced the pi launcher).
    // Rows are stamped with machine/workspace/item as of the turn boundary (ADR 0018), not as of the ingest.
    const stamper = createWolfStamper({ den: config.den, workspace: cwd, env, home: { wolf: config.identity.name, cid: String(conversation.id) } });
    stamper.syncThreads();
    // Legacy readers for backfill: <wolvesRoot>/local/<wolf> is the wolf's home, mirrors of VPS hosts sit next to local.
    const backfill = opts.usageBackfill === undefined ? backfillSourceFor(config.file) : opts.usageBackfill || undefined;
    const usageLedgerDir = opts.usageLedgerDir ?? join(config.den, "usage-ledger");
    const threadCosts = new ThreadCosts(usageLedgerDir, {
      ...(opts.usagePriceOverride ? { priceOverride: opts.usagePriceOverride } : {}),
      split: {
        wolf: config.identity.name,
        den: config.den,
        machine: usage().machineId(env),
        timeZone: env.WOLFPACK_OWNER_TIMEZONE?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    });
    const ingester = usage().createIngester({
      onIngested: () => threadCosts.refresh(),
      den: config.den,
      stamp: stamper.registry.apply,
      wolf: config.identity.name,
      ...(opts.usagePriceOverride ? { priceOverride: opts.usagePriceOverride } : {}),
      log,
      ...(opts.usageIngest ? { ingest: opts.usageIngest } : {}),
      ...(opts.usageIngestDebounceMs !== undefined ? { debounceMs: opts.usageIngestDebounceMs } : {}),
      // The machine ledger comes only from the caller (the wolfd bin); otherwise it stays inside this wolf's den, never under $HOME.
      ledgerDir: usageLedgerDir,
      ...(opts.usageLedgerDir ? {} : { logDir: join(config.den, "usage-ledger") }), // the bin keeps the default ~/.wolfpack/logs
      ...(backfill ? { backfill } : {}),
    });
    ingester.start();
    // The classifier's fast-tier call (classifier-model.ts). A scripted `models` registry has no real provider: none then.
    const classifierModel = opts.classifierModel ?? (opts.models ? undefined : buildClassifierModel(table));
    const loopDraft = opts.loopDraft ?? (opts.models ? undefined : buildLoopDrafter(table));
    // Feature threads: fresh ownerless conversations configured like home (reconciled again when reopened).
    const convs: ThreadConversations = {
      halt: (ids, unsent) => engine.conversations.halt(ids, unsent),
      create: async (kind) => {
        const key = await prompts.sync();
        const conv = await engine.conversations.create(kind === "loop" ? forLoop(desired) : { ...desired });
        prompts.mark(conv, key);
        return conv;
      },
      get: async (id) => {
        const conv = await engine.conversations.get(id);
        // A feature thread whose workspace was created keeps its cwd there (home's would move it back).
        const saved = loadThreads(config.den).find((t) => t.conversationId === id);
        if (folderId) ensureFolderWorkspace(dirname(config.file), folderId); // a folder workspace deleted meanwhile is re-created, never swapped for git
        let workspace = saved?.workspace;
        if (saved && workspace && !existsSync(workspace.path)) {
          // The worktree was removed behind our back: back to the wolf's workspace, and say so.
          log(`server error: thread ${saved.id}: feature workspace ${workspace.path} is gone; its cwd falls back to ${cwd}`);
          setThreadWorkspace(config.den, saved.id, undefined);
          workspace = undefined;
        }
        if (workspace) await rules.prepare(workspace.path);
        const key = await prompts.sync(); // a key older than what `want` is composed from only costs one recompose
        const want = workspace ? { ...desired, cwd: workspace.path, instructions: contextFor(workspace.path).instructions } : { ...desired };
        if (conv) {
          const tiered = withTier(want, saved ? settingsOfSaved(saved).tier : "main", saved?.model);
          await reconcile(conv, saved?.kind === "loop" ? forLoop(tiered) : tiered, dropProviderSession(conv));
          prompts.mark(conv, key);
        }
        return conv;
      },
      setTier: (conv, tier, stored) => conv.configure(modelForThread(tier, stored)),
    };
    let watchdog: WatchdogHandle | undefined; // started once `server` exists
    const activityBag = activityOpt(env, config.identity.name, config.file, log);
    const activityPub = "activity" in activityBag ? activityBag.activity : undefined;
    const server = new WolfServer({
      drain: engine.drain,
      threadCosts,
      usageLedger: {
        dir: usageLedgerDir,
        refresh: () => ingester.refresh(),
        ...(opts.usagePriceOverride ? { priceOverride: opts.usagePriceOverride } : {}),
      },
      ...(classifierModel ? { classifierModel } : {}),
      ...(loopDraft ? { loopDraft } : {}),
      ...(opts.beforeOpenerSave ? { beforeOpenerSave: opts.beforeOpenerSave } : {}),
      onTurnEnd: (cid) => {
        stamper.turnEnd(cid);
        const tid = threadIdOfConversation(cid);
        if (tid) watchdog?.turnEnd(tid); // the turn-end event: the thread's bash calls are settled
        ingester.trigger();
      },
      name: config.identity.name,
      wolfHome: dirname(config.file),
      ...(config.identity.file ? { identityFile: config.identity.file } : {}),
      promptBlocks: context.blocks,
      toolInfos: extensions.flatMap((e) => (e.tools ?? []).map((t) => ({ name: t.name, description: t.description, extension: e.name }))),
      configFile: config.file,
      env,
      modelTable: table,
      applyCompactionStartAt: (startAt) => engine.setCompactionStartAt(startAt),
      ...(opts.restart ? { restart: opts.restart } : {}),
      ...(env.WOLFPACK_STALL_TIMEOUT_MS !== undefined && Number.isFinite(stallEnv) && stallEnv >= 0 ? { stallTimeoutMs: stallEnv } : {}),
      workspace: cwd, // header git tree: the home thread's git workspace
      workspaceId: wsId,
      domains: config.identity.domains,
      capabilities: wsSettings.capabilities,
      conversation,
      conversations: convs,
      den: config.den,
      workspaceOps: { workspacesRoot: wsSettings.root, ...readRebuildConfig(config.file) },
      tierModels: Object.fromEntries((["main", "smart", "fast"] as const).map((t) => [t, resolveWolfModel(config, t, table).modelId])),
      tierProviders,
      kbRoot: kbDomains,
      askBridge,
      threadBridge,
      threadReviewBridge,
      subagents: {
        bridge: subagentBridge,
        wolfHome: dirname(config.file),
        workspace: cwd,
        instructionsFor: composeAt,
        ...(wi
          ? {
              hubStandards: () => wi.snapshot(wsId).standards,
              workspaceRules: rules.section,
              beforeSpawn: hubRefresh.forSpawn,
            }
          : {}),
        workspacesRoot: wsSettings.root,
        mergeStyle: wsSettings.merge,
        capabilities: wsSettings.capabilities,
        ...(wsSettings.file && Object.keys(wsSettings.file.standardNeeds).length ? { standardNeeds: wsSettings.file.standardNeeds } : {}),
        onChildStarted: (cid, item, at) => stamper.childStarted(cid, item, at),
        autosquash: wsSettings.autosquash,
        ...(config.subagents?.maxRunning !== undefined ? { maxRunning: config.subagents.maxRunning } : {}),
        // Per-host cap and slot directory: shared by every wolfd on the host (env WOLFPACK_SUBAGENT_HOST_MAX / _SLOTS).
        ...(Number(env.WOLFPACK_SUBAGENT_HOST_MAX) >= 1 ? { hostMax: Number(env.WOLFPACK_SUBAGENT_HOST_MAX) } : {}),
        ...(Number(env.WOLFPACK_SUBAGENT_SLOT_POLL_MS) > 0 ? { slotPollMs: Number(env.WOLFPACK_SUBAGENT_SLOT_POLL_MS) } : {}),
        slotDir: env.WOLFPACK_SUBAGENT_SLOTS || join(slotRunDir, "subagent-slots"),
        getConversation: (id) => engine.conversations.get(id),
        releaseOwner: (taskId) => engine.conversations.releaseOwner(taskId),
        releaseModel: async (conversationId) => {
          const sessionId = await engine.conversations.providerSessionId(conversationId);
          if (sessionId) (opts.modelRelease ?? wolfModels.forget)(sessionId);
        },
        createOwned: (ownerId, init) => engine.conversations.createOwned(ownerId, { ...desired, ...init }),
        resolveTier: (tier) => {
          const m = resolveWolfModel(config, tier, table);
          return { provider: m.provider, modelId: m.modelId, ...(m.thinking ? { thinking: m.thinking } : {}) };
        },
        registeredTools: () => engine.toolNames(),
      },
      memoryExtension: memoryExtensionInstalled(extensions),
      librarian: config.memory.librarian,
      ...(kbRoots ? { kbRoots } : {}),
      memoryConfig: {
        sandbox: !!config.sandbox,
        disabled: config.extensionConfig.memory?.enabled === false,
        consolidation: {
          threshold: config.memory.consolidation.threshold,
          poolTarget: config.memory.consolidation.poolTarget,
          trigger: config.memory.consolidation.trigger,
          interval: effectiveConsolidationInterval(config.memory.consolidation.interval),
        },
      },
      work: { endpoint: env.WORK_ENDPOINT, token: wolfToken(env)?.token, perWolf: wolfToken(env)?.perWolf },
      ...hubEventsOpt(env),
      ...(wi ? { onInstructionsChanged: hubRefresh.onInstructionsChanged, onHubResync: hubRefresh.onResync } : {}),
      ...(packSkills ? { onPackSkillsChanged: hubRefresh.onPackSkillsChanged } : {}),
      onHubAlive: hubRefresh.onAlive,
      // Also without a hub: the wolf's own skills change while it runs.
      beforeSubmit: async (threadId: string) => {
        const conv = server.threads.get(threadId)?.conv.id;
        await rules.prepare(cwd, loadThreads(config.den).find((t) => t.conversationId === conv)?.workspace?.path);
        await hubRefresh.forTurn();
        const thread = server.threads.get(threadId);
        // A running turn keeps its prompt; the next idle one picks the change up.
        if (thread && !thread.isRunning) {
          hubRefresh.keep(loadThreads(config.den).map((t) => rules.idAt(t.workspace?.path ?? cwd)));
          await prompts.apply(thread.conv);
        }
      },
      ...activityBag,
      onError: (e) => log(`server error: ${String(e)}`),
    });
    watchdog = startWatchdog({
      ...config.watchdog,
      ...(activityPub ? { onKills: makeKillNotifier({ emit: (d) => activityPub.emit(d) }) } : {}),
      // an owner's thread part is the thread id; a subagent's is its own id (`<parent>/sub-x`), which the registry serves too
      threadAlive: (id) => {
        const t = server.threads.get(id);
        const state = (t?.threadSummary() as { state?: SubagentState } | undefined)?.state;
        return t !== undefined && state !== "done" && state !== "failed" && state !== "stopped";
      },
    });
    await server.attach();
    opened.threads = server.threads;
    const commandRecords = join(config.den, "running-commands");
    await endDeadCommands(commandRecords, log);
    recordCommandsIn(commandRecords);
    await engine.resume();
    const url = opts.socket ? await server.listenSocket(opts.socket) : await server.listen(opts.port ?? config.serve.port ?? 0);
    // Timer last, once the wolf serves: a librarian sweeps on its interval (default 1m), like the VPS harness.
    const sweepTimer = sweep ? startSweepTimer(sweep, config.memory.sweepInterval ?? "1m", log) : undefined;
    connections?.start();
    asks?.start();
    helperAsks?.start();
    const shutdown = async () => {
      const saved = connections?.stopRenewals();
      const reapBy = Date.now() + REAP_WAIT_MS;
      try {
        if (sweepTimer) clearInterval(sweepTimer);
        watchdog?.stop();
        ingester.stop();
        wi?.close();
        packSkills?.close();
        await helperAsks?.stop();
        await (asks ?? connections)?.stop();
        await server.close();
        await engine.close();
        wolfModels.dispose();
        await sandbox?.close();
        restoreEnv();
        // asked again: turns that ended during the close have queued reaps too
        const late = new Promise((r) => setTimeout(r, Math.max(0, reapBy - Date.now())).unref());
        await Promise.race([watchdog?.stop(), late]);
      } finally {
        await saved;
      }
    };
    let closing: Promise<void> | undefined;
    return {
      url,
      config,
      engine,
      server,
      conversation,
      ...(kbRoots ? { kbRoots } : {}),
      ...(sandbox ? { sandbox } : {}),
      // Memoized: a second stop signal must not cut a running close short.
      close: () => (closing ??= shutdown()),
      renewing: () => connections?.renewing() ?? false,
      renewalsSaved: async () => connections?.stopRenewals(),
    };
  } catch (e) {
    await engine.close().catch(() => {});
    wolfModels.dispose();
    throw e;
  }
}

/**
 * Load wolf.yaml `extensions` via the harness loader (`<den>/extensions/<name>/index.js`, wolfpack-memory included).
 * `extra` REPLACES a configured extension of the same name (it is not loaded at all), so tests that inject their own
 * memory extension never get a second observer, consolidation timer or set of routes.
 * wolfd has no host timer, so the memory extension's own consolidation timer is the one timer; the engine attaches the
 * one conversation reader.
 * Nothing is started here: the memory factory only builds closures (its timer starts lazily on the first observation
 * and stops with the engine), so a later extension failing leaves nothing running to tear down; startWolf's catch
 * restores the env and closes the sandbox.
 * A missing extension is a warning (as before); one that is present but fails to build (a gate refusing
 * a misconfigured sandbox, a broken bundle) refuses to start the wolf rather than booting quietly without it.
 */
async function loadConfiguredExtensions(
  config: WolfConfig,
  env: NodeJS.ProcessEnv,
  modelTable: ModelTable,
  extra: readonly Extension[],
  log: (line: string) => void,
  sweep?: SweepManager,
  onCardTool?: (name: string) => void,
): Promise<Extension[]> {
  const names = withoutProvided(config.extensions, extra);
  if (names.length === 0) return [];
  const blocks: Record<string, unknown> = { ...config.extensionConfig };
  if (names.includes("memory")) blocks.memory = { ...config.extensionConfig.memory, ...config.memory };
  const result = await loadExtensions(names, {
    wolfDen: config.den,
    wolfName: config.identity.name,
    domains: config.identity.domains,
    runtime: "pi-durable",
    wolfConfig: { name: config.identity.name, domains: config.identity.domains, ...blocks, ...(config.sandbox ? { sandbox: config.sandbox } : {}) },
    env,
    modelTable,
    ...(onCardTool ? { onCardTool } : {}),
    workspace: config.capability.workspace,
    // wolfd always installs the card-raising ask (see startWolf).
    capabilities: { askCards: true },
    ...(sweep ? { sweep } : {}),
  });
  reportLoad(result, { info: log, warn: (l) => log(`warning: ${l}`) });
  const broken = result.failed.filter((f) => !f.notFound);
  if (broken.length > 0) throw new Error(`extension ${broken.map((f) => `${f.name}: ${f.error}`).join("; ")}`);
  return result.extensions;
}

/** The KB roots the memory extension promotes into (and the KB routes read): KB_BASE + KB_OPS from the effective env. */
function kbRootsFor(config: WolfConfig, env: NodeJS.ProcessEnv): KbRoots | undefined {
  if (!env.KB_BASE || !env.KB_OPS) return undefined;
  return { kbBase: env.KB_BASE, opsRoot: env.KB_OPS, denLocal: env.KB_DEN_LOCAL ?? join(config.den, "kb") };
}

function librarianSweepFor(
  config: WolfConfig,
  env: NodeJS.ProcessEnv,
  table: ModelTable,
  log: (line: string) => void,
  sweepTick?: SweepWorkerConfig["sweepTick"],
): SweepManager {
  if (!env.KB_BASE || !env.KB_OPS)
    throw new Error(`${config.identity.name}: memory.librarian needs KB_BASE and KB_OPS (a sandbox with a KB copy provides them)`);
  const roots: KbRoots = { kbBase: env.KB_BASE, opsRoot: env.KB_OPS, denLocal: join(config.den, "kb") };
  return startLibrarianSweep({ roots, table, env, log, events: { den: config.den, wolf: config.identity.name }, ...(sweepTick ? { sweepTick } : {}) });
}

/** Is the memory extension among what was installed (configured, or injected by a test)? */
/** wolf.yaml `activity: { publish: false }` turns activity publishing off (default on). */
function readActivityPublish(file: string): boolean {
  try {
    const doc = parseYaml(readFileSync(file, "utf8")) as { activity?: { publish?: unknown } } | null;
    return doc?.activity?.publish !== false;
  } catch {
    return true;
  }
}

/** The activity publisher (live pack map), when this wolf reaches a hub and publishing is not turned off. */
function activityOpt(env: NodeJS.ProcessEnv, wolf: string, file: string, log: (l: string) => void): { activity: ActivityPublisher } | Record<string, never> {
  const target = hub().targetFrom(env, { endpoint: env.WORK_ENDPOINT, token: wolfToken(env)?.token });
  // WOLFPACK_ACTIVITY_LANE (off unless set): durable events go to workerd's outbox through this directory; the direct post stays as the fallback.
  const lane = env.WOLFPACK_ACTIVITY_LANE?.trim() || undefined;
  if ((!target && !lane) || !readActivityPublish(file)) return {};
  return { activity: new ActivityPublisher({ target, wolf, log, ...(lane ? { lane } : {}) }) };
}

/** The hub event stream wolfd follows for approved graduations, when this wolf reaches a hub. */
function hubEventsOpt(env: NodeJS.ProcessEnv): { hubEvents: NonNullable<ReturnType<ReturnType<typeof hub>["targetFrom"]>> } | Record<string, never> {
  const target = hub().targetFrom(env, { endpoint: env.WORK_ENDPOINT, token: wolfToken(env)?.token });
  return target ? { hubEvents: target } : {};
}

function memoryExtensionInstalled(installed: readonly Extension[]): boolean {
  return installed.some((e) => e.name === "wolfpack-memory");
}

/**
 * The conversation's active tool list: the wolf.yaml `tools:` names plus every tool the loaded extensions register
 * (task_bind, memory tools, ...). a host that passes no selection leaves pi-durable offers it the whole registry;
 * wolfd selects by name, so it must name the extension tools too or the model is never offered them.
 */
function withExtensionTools(configured: readonly string[], registered: readonly string[]): string[] {
  return [...new Set([...configured, ...registered])].sort();
}

/** `root(init)` only applies at creation; on later starts configure when stored state differs from desired. */
async function reconcile(conv: EngineConversation, want: ConfigureOptions, onInstructionsChanged?: () => Promise<void>): Promise<void> {
  const w = await conv.watch();
  const have = w.snapshot.agent;
  await w.stop();
  const haveTools = Array.isArray(have.tools) ? have.tools : undefined;
  const sameTools =
    haveTools !== undefined && want.tools !== undefined && haveTools.length === want.tools.length && want.tools.every((t, i) => haveTools[i] === t);
  const same =
    have.model?.provider === want.model?.provider &&
    have.model?.modelId === want.model?.modelId &&
    have.cwd === want.cwd &&
    have.instructions === want.instructions &&
    (have.thinkingLevel ?? undefined) === (want.thinkingLevel ?? undefined) &&
    sameTools;
  if (!same) await conv.configure(want);
  // A recorded (snapshotted) Claude system prompt would outlive the edit, and the engine has no way to reconfigure it in place: drop the provider session so the next round rebuilds it (only on a real change; conversation history lives in the engine and is kept).
  if (have.instructions !== want.instructions) await onInstructionsChanged?.();
}

/** The `worktree:` block of wolf.yaml (root, autosquash; what workerd generates), the fallback when no workspace.yaml is found; the engine's config loader ignores it. The one place that knows where the block lives. */
export function readWorkspacesConfig(file: string): { workspaces?: { root?: string; autosquash?: boolean } } | null {
  try {
    const doc = parseYaml(readFileSync(file, "utf8")) as { worktree?: { root?: unknown; autosquash?: unknown } } | null;
    const w = doc?.worktree;
    if (!w || typeof w !== "object" || Array.isArray(w)) return null;
    return {
      workspaces: {
        ...(typeof w.root === "string" ? { root: w.root } : {}),
        ...(w.autosquash === true ? { autosquash: true } : {}),
      },
    };
  } catch {
    return null;
  }
}

/** `pnpmPath` and `storeDir` of the worktree block of wolf.yaml (rebuild settings); absent keys fall back to defaults. */
function readRebuildConfig(file: string): { pnpmPath?: string; storeDir?: string } {
  try {
    const doc = parseYaml(readFileSync(file, "utf8")) as { worktree?: Record<string, unknown>; workspaces?: unknown } | null;
    const w = doc?.worktree && typeof doc.worktree === "object" ? doc.worktree : undefined;
    return { ...(typeof w?.pnpmPath === "string" ? { pnpmPath: w.pnpmPath } : {}), ...(typeof w?.storeDir === "string" ? { storeDir: w.storeDir } : {}) };
  } catch {
    return {};
  }
}

/** wolfd's wolf home is <wolvesRoot>/local/<wolf>; the mirrored hosts are the other directories of wolvesRoot. Undefined when the home is elsewhere. */
function backfillSourceFor(wolfYaml: string): UsageBackfillSource | undefined {
  const home = dirname(wolfYaml);
  const localRoot = dirname(home);
  if (basename(localRoot) !== "local") return undefined;
  const wolvesRoot = dirname(localRoot);
  return { wolvesRoot, hosts: usage().mirroredHosts(wolvesRoot) };
}
