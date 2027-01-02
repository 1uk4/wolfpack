import { discoverWolves, loadWolfConfig, packConfigPath, readPackModels } from "@wolfpack/engine";
import { kbOpsDir, wolvesDir as defaultWolvesDir, workerdPort } from "@wolfpack/client/node";
import { startSharedWorkServer } from "../adapters/work-server.js";
import type { SharedWorkServer, StartWorkServer } from "../ports/work-server.js";
import { readBundleComponents } from "../services/host-update-state/bundle-versions.js";
import { WorkerdServer, VERSION as WORKERD_VERSION } from "../router/proxy.js";
import { createPresenceReporter, type PresenceReporter } from "../services/presence.js";
import { createLoadSampler } from "../services/machine-load.js";
import { createLiveLoad } from "../services/live-load.js";
import { createWolfTokens } from "../services/wolf-tokens.js";
import { keyUsesFileFor, machineName, readMachineChannel, subscriptionFile } from "@wolfpack/client/node";
import { HubLink, type LinkStatus } from "../adapters/link.js";
import { createMachineUpdater, manifestUrlFor, readUpdaterSubscription, startAutoUpdate, manifestOverride } from "../services/updater/wire.js";
import { installRoot, pickAdapter } from "../services/updater/adapters.js";
import { currentVersion, previousVersion } from "../services/updater/layout.js";
import { rootStatus, toUpdateState } from "../services/updater/status.js";
import { oneshotDrains } from "../services/updater/request.js";
import { checkedUpdateState, startChannelCheck } from "../services/updater/channel-check.js";
import { canRestartSelf, hasRootUpdateUnits, createCommandRunner, execSystemctl, restartWolves, type WolfControl } from "../router/commands.js";
import type { KeyHandler } from "../ports/key-handler.js";
import { createKeyStore, readKeyPresence } from "../services/key-store.js";
import { KeyChecker, type FetchLike } from "@wolfpack/client/runtime";
import {
  insecureHubWarning,
  loadHubConfig,
  withHubEnv,
  withMachineId,
  withOwnerTimezone,
  withUsagePrices,
  workerdConfigDir,
  type HubConfig,
} from "../adapters/hub-config.js";
import { feedActivity } from "../services/activity-feed.js";
import { feedContributions, feedDisabledReason } from "../services/feed.js";
import { Outbox, httpOutboxSender, writeReceiptFile } from "../services/outbox.js";
import { createOutboxFlusher, type OutboxFlusher } from "../services/outbox-flusher.js";
import { existsSync, realpathSync, statSync } from "node:fs";
import { resolveWorkspacesRoot } from "@wolfpack/workspaces";
import { readWorkspacesConfig } from "../adapters/workspaces-config.js";
import { dirname, join, relative, resolve, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isFreshMachine, syncPackModels } from "../services/pack-models.js";
import { startWakeMonitor, type WakeOptions } from "../services/wake.js";
import { toLinkWolf } from "../adapters/link-wolf.js";
import type { LinkWolf, WolfSendArgs } from "@wolfpack/protocol";
import { WorkerRelay } from "../router/relay.js";
import { KbSync, type KbSyncOptions } from "@wolfpack/kb-store/sync";
import { startWorkCopySync, type WorkCopySyncLoop } from "@wolfpack/work/node";
import { Supervisor, type SupervisorOptions } from "../services/supervisor.js";
import { ensureDirectToken } from "../router/direct-token.js";
import { SigningKeyHolder } from "../router/signed-auth.js";
import type { KbDirectOptions } from "@wolfpack/kb-read";
import { loadOrCreateMachineKey } from "../adapters/machine-key.js";
import { createUsagePoster, hubSummariesEnabled, usagePosterConfig, type UsagePoster } from "@wolfpack/usage";
import { createV1Client } from "@wolfpack/client";
import { defaultLedgerDir, priceOverrideFromEnv } from "@wolfpack/usage";
import { wolfLimitsSource, wolfUsageSource } from "../adapters/ask-wolf.js";
import { createLimitsPoster } from "../services/limits-poster.js";
import { apiWolfNames, wolfTransport } from "../adapters/wolf-transport.js";
import { createPackRuntime, type PackRuntime } from "../services/pack-runtime.js";
import { instancesOf } from "../services/instances.js";

export interface RunWorkerdOptions extends Omit<SupervisorOptions, "wolves"> {
  /** Directory holding `<wolf>/wolf.yaml`. Default: ~/wolves/local. */
  wolvesDir?: string;
  /** Key storage for key.set / key.remove (the Keys task injects it). Absent = those commands are not advertised. */
  keys?: KeyHandler;
  /**
   * The machine's key file (explicit; never inferred). With it, workerd stores keys sent by key.set there and reports key presence.
   * Set only by --key-file / WORKERD_KEY_FILE; there is no default location. Without it key.set/key.remove are not advertised and no Pack keys are reported.
   * my-hub: the shared /var/lib/workerd-wolves/keys.env (0640, group-readable). Dev stack: set by packages/devtools/src/stack/dev-stack.mjs inside the sandbox.
   */
  keyFile?: string;
  /** Mode of the key file (default 0600; my-hub uses 0o640 with a shared group). Env WORKERD_KEY_FILE_MODE (octal). */
  keyFileMode?: number;
  port?: number;
  host?: string;
  only?: string[];
  /** Test seam: how the shared sandbox work server is started (default: the local work server). */
  startWorkServer?: StartWorkServer;
  /** Hub link config. Default: ~/.wolfpack/workerd/hub.json when paired; none = no link. */
  hub?: HubConfig | false;
  /** Config dir for hub.json (default ~/.wolfpack/workerd). */
  configDir?: string;
  /** Laptop flag for presence (clean close = asleep). Default: macOS. */
  laptop?: boolean;
  /** Test seams for the link. */
  linkOptions?: { baseMs?: number; capMs?: number; rand?: () => number; retryBaseMs?: number; foreignRetries?: number; sendWindow?: number };
  wake?: Partial<WakeOptions>;
  /** Librarian-ops root where receipts are written (`<kbOps>/receipts/<wolf>/`). Default env KB_OPS, else `<wolvesDir>/../librarian` for an explicit wolvesDir, else the resolver's kbOpsDir. */
  kbOps?: string;
  /** Contribution outbox directory. Default `<configDir>/outbox`. */
  outboxDir?: string;
  /** How often the work/record/activity outbox is replayed to the hub, ms (default 5000). */
  outboxFlushMs?: number;
  /** Write each wolf's wolf.yaml from pack + local.yaml on a pack change and restart only the wolves whose models, plugins, runtime or persona changed. Default off (env WORKERD_GENERATE_WOLF_YAML=1): it replaces hand-written wolf.yaml files (kept as wolf.yaml.hand-written). */
  generateWolfYaml?: boolean;
  /** How often the presence frame is re-sent to the hub, ms (default 30000; it also goes out on welcome and on wolf changes). */
  presenceEveryMs?: number;
  /** Test seam: resend overdue contribution acks after this long, ms. */
  ackTimeoutMs?: number;
  /** Where the hub-synced KB mirror lives (Syncthing no longer carries the KB, only den backups). Default env WORKERD_KB_MIRROR_DIR, else `<configDir>/kb-mirror`. */
  kbMirrorDir?: string;
  /** Make mirror content group-readable (files 0640, dirs 0750; hub.json/outbox/.sync stay private). Env WORKERD_KB_MIRROR_GROUP_READ=1. Default off. */
  kbMirrorGroupRead?: boolean;
  /** Mirror layout: "flat" (default) or "base" (`<mirror>/domains/<d>/`). Env WORKERD_KB_LAYOUT. */
  kbMirrorLayout?: "flat" | "base";
  /** Test seams for the KB sync. */
  kbSync?: Partial<Omit<KbSyncOptions, "hubUrl" | "token" | "mirrorDir">>;
  /** Local work copy for offline task_query (docs/architecture/workerd.md). OFF unless `enabled` or WORKERD_WORK_COPY=1. `dir`: env WORKERD_WORK_COPY_DIR, else `<configDir>/work-copy`. `everyMs`: env WORKERD_WORK_COPY_EVERY_MS, default 60000. Staleness age is read by the wolf (WORKERD_WORK_COPY_STALE_MS, default 24 h). */
  workCopy?: { enabled?: boolean; dir?: string; everyMs?: number };
  /** How often the kb inbox lanes are scanned for contributions to send over the link, ms (default 5000). */
  feedIntervalMs?: number;
  /** The hub's inbox root when hubd runs on this host (default env HUBD_INBOX_ROOT). The feed is skipped when kbOps/inbox is that dir. */
  hubInboxRoot?: string;
  /** Turn the inbox feed off. Also env WORKERD_FEED=0. A workerd that shares a host (and lanes) with hubd, e.g. on my-hub hosting a wolf, MUST set it. */
  feed?: boolean;
  /** Queue wolfd's activity lane (`<kbOps>/activity/<wolf>`) in the outbox. Default off. Also env WORKERD_ACTIVITY_FEED=1. */
  activityFeed?: boolean;
  /**
   * Link-only mode (env WORKERD_LINK_ONLY=1): open the hub link and the KB sync, announce `announce` to the hub, and supervise NOTHING:
   * no wolf discovery, no wolfd spawned, no work server. For a host whose wolves run from their own units (my-hub hosting Alpha).
   */
  linkOnly?: boolean;
  /** Link-only: the wolf names announced in hello (env WORKERD_ANNOUNCE, comma separated). Domains are sent empty: the hub registry is the source. */
  announce?: string[];
  /**
   * The daily usage summary poster (ADR 0019). Default: on only for the production entry (no `hub` and no `configDir` override), so a test never reads the
   * real ledger. An explicit object turns it on with that ledgerDir. `false` = off. ledgerDir defaults to defaultLedgerDir() (env WOLFPACK_USAGE_DIR).
   */
  usage?: { ledgerDir?: string; intervalMs?: number } | false;
}

/** Link-only may only listen on loopback. */
export const isLoopbackHost = (h: string): boolean => h === "127.0.0.1" || h === "::1" || h === "localhost";

/** Parse WORKERD_LINK_ONLY (1/true/yes/on). */
export const envLinkOnly = (env: NodeJS.ProcessEnv = process.env): boolean => /^(1|true|yes|on)$/i.test(env.WORKERD_LINK_ONLY ?? "");
export const envAnnounce = (env: NodeJS.ProcessEnv = process.env): string[] =>
  (env.WORKERD_ANNOUNCE ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

/** WORKERD_KB_MIRROR_DIR (trimmed, empty = unset) and WORKERD_KB_MIRROR_GROUP_READ (ONLY the exact value "1" enables it; setup.sh checks the same). */
export const envKbMirror = (env: NodeJS.ProcessEnv = process.env): { dir?: string; groupRead: boolean } => ({
  dir: env.WORKERD_KB_MIRROR_DIR?.trim() || undefined,
  groupRead: (env.WORKERD_KB_MIRROR_GROUP_READ ?? "").trim() === "1",
});

/**
 * Why group-read mirror modes must NOT be used for this mirror dir, or undefined when fine. Refuses when the mirror equals, contains or sits
 * inside the private config dir (hub.json), equals/contains/sits inside the outbox, or when hub.json / outbox/ exist inside the mirror.
 */
/** Where the pack's config.yaml lives: the engine's path by default; beside the state dir (`<dirname(configDir)>/config.yaml`) only for an explicit configDir (tests). */
export function packConfigFileFor(configDir?: string): string {
  return configDir ? join(dirname(configDir), "config.yaml") : packConfigPath();
}

export function groupReadConflict(mirrorDir: string, configDir: string, outboxDir: string): string | undefined {
  // Symlinks are resolved where the path exists, so a mirror dir that is a symlink into the config dir is caught.
  const real = (p: string): string => {
    // Not-yet-existing paths: resolve the nearest existing ancestor (macOS /var -> /private/var) and re-append the rest.
    let cur = resolve(p);
    const rest: string[] = [];
    for (;;) {
      try {
        return join(realpathSync(cur), ...rest);
      } catch {
        const up = dirname(cur);
        if (up === cur) return resolve(p);
        rest.unshift(cur.slice(up.length + 1));
        cur = up;
      }
    }
  };
  const m = real(mirrorDir);
  const inside = (a: string, b: string): boolean => {
    const r = relative(b, a);
    return r === "" || (r !== ".." && !r.startsWith(".." + sep) && !isAbsolute(r));
  };
  for (const [name, p] of [
    ["config dir", configDir],
    ["outbox", outboxDir],
  ] as const) {
    const q = real(p);
    if (inside(m, q) || inside(q, m)) return `the mirror dir ${m} equals, contains or is inside the ${name} ${q}`;
  }
  for (const n of ["hub.json", "outbox"]) if (existsSync(join(m, n))) return `${join(m, n)} exists inside the mirror dir`;
  return undefined;
}

/** A WORKERD_KB_MIRROR_GROUP_READ value that is neither "1" (on) nor "0"/empty (off): returned so the caller can warn that it is treated as OFF. */
export const badGroupReadValue = (env: NodeJS.ProcessEnv = process.env): string | undefined => {
  const v = (env.WORKERD_KB_MIRROR_GROUP_READ ?? "").trim();
  return v === "" || v === "0" || v === "1" ? undefined : v;
};

export interface RunningWorkerd {
  url: string;
  supervisor: Supervisor;
  /** The hub link, when paired. */
  link?: HubLink;
  /** The hub KB mirror sync, when paired. */
  kbSync?: KbSync;
  server: WorkerdServer;
  /** Discovery problems (broken wolf.yaml files), already logged. */
  errors: string[];
  close(): Promise<void>;
}

/** Where receipts and contributions live: opts.kbOps > env KB_OPS > env WOLFPACK_KB_OPS > `<explicit wolvesDir>/../librarian` > the resolver default (`<wolves root>/librarian`). */
export function resolveKbOps(opts: Pick<RunWorkerdOptions, "kbOps" | "wolvesDir">, env: Record<string, string | undefined> = process.env): string {
  return opts.kbOps ?? (env.KB_OPS?.trim() || env.WOLFPACK_KB_OPS?.trim() || (opts.wolvesDir ? join(dirname(opts.wolvesDir), "librarian") : kbOpsDir(env)));
}

/** The wolf's workspaces root, from its config; a config that cannot be read or parsed gives undefined (the old single row), never an error. Cached on the file's mtime. */
const rootCache = new Map<string, { m: number; root: string | undefined }>();
export function workspacesRootOf(file: string): string | undefined {
  try {
    const m = statSync(file).mtimeMs;
    const hit = rootCache.get(file);
    if (hit && hit.m === m) return hit.root;
    const root = resolveWorkspacesRoot(dirname(file), readWorkspacesConfig(file));
    rootCache.set(file, { m, root });
    return root;
  } catch {
    return undefined;
  }
}

export async function runWorkerd(opts: RunWorkerdOptions = {}): Promise<RunningWorkerd> {
  const log = opts.log ?? ((l: string) => process.stderr.write(`${new Date().toISOString()} ${l}\n`));
  const root = opts.wolvesDir ?? defaultWolvesDir();
  const env = opts.env ?? process.env; // every switch below is read from here, never from process.env directly
  const linkOnly = opts.linkOnly ?? envLinkOnly(env);
  const announce = linkOnly ? [...new Set(opts.announce ?? envAnnounce(env))] : [];
  if (linkOnly) {
    if (!announce.length) throw new Error("link-only mode needs at least one announced wolf (--announce <name> or WORKERD_ANNOUNCE)");
    if (opts.hub === false) throw new Error("link-only mode needs a hub link");
    const lh = opts.host ?? env.WORKERD_HOST;
    if (lh && !isLoopbackHost(lh)) throw new Error(`link-only mode only listens on loopback (127.0.0.1, ::1, localhost), not ${JSON.stringify(lh)}`);
    if (opts.only?.length) throw new Error("link-only mode supervises nothing: `only` is not allowed");
    if (opts.command) throw new Error("link-only mode spawns nothing: `command` (--wolfd) is not allowed");
    log(`[workerd] link-only: supervising no wolves; announcing ${announce.join(", ")}`);
  }
  const found = linkOnly ? { wolves: [], errors: [] } : discoverWolves(root);
  const wolvesAtStart = found.wolves.length; // once, at startup: a wolf provisioned later must not re-enable starter-model seeding
  const errors = found.errors.map((e) => e.message);
  for (const e of errors) log(`[workerd] skipping wolf: ${e}`);
  const wolves = found.wolves.map((l) => l.config).filter((w) => !opts.only?.length || opts.only.includes(w.identity.name));
  // Wolves that share a sandbox root share ONE ledger copy, so exactly one work server writes it, and it must outlive any
  // single wolf (a restarting wolf must not take the ledger down): workerd owns it, wolfd processes attach via the run file.
  const workServers: SharedWorkServer[] = [];
  for (const sandboxRoot of new Set(wolves.flatMap((w) => (w.sandbox ? [w.sandbox.root] : [])))) {
    try {
      const srv = await startSharedWorkServer(sandboxRoot, { startWorkServer: opts.startWorkServer });
      workServers.push(srv);
      log(`[workerd] sandbox ${sandboxRoot}: work server ${srv.url} (the only ledger writer)`);
    } catch (e) {
      // The wolves of this root will refuse to start with the same reason; say it once here.
      log(`[workerd] sandbox ${sandboxRoot}: no shared work server: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // Link-only never spawns; a placeholder command also keeps the Supervisor from resolving @wolfpack/wolfd (absent in the single-file bundle).
  const hubCfg = opts.hub === false ? undefined : (opts.hub ?? loadHubConfig(opts.configDir));
  // The pack's usage.prices reaches each wolfd through its env (wolfd has no hub access). Best effort: an unreachable hub means no override.
  let spawnEnv = withHubEnv(withMachineId(opts.env ?? process.env, hubCfg), hubCfg);
  if (hubCfg && usagePosterConfig(opts)) {
    try {
      const doc = await Promise.race([
        createV1Client({ baseUrl: hubCfg.hubUrl, token: hubCfg.token }).pack.get(),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timed out")), 5_000).unref()),
      ]);
      spawnEnv = withOwnerTimezone(withUsagePrices(spawnEnv, doc.pack), doc.pack);
    } catch (e) {
      log(`[workerd] usage: no pack price override: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // The same override for what workerd itself reads from the ledger.
  const priceOverride = priceOverrideFromEnv(spawnEnv, (l) => log(`[workerd] ${l}`));
  // Each wolfd learns this machine's id from the hub host id (usage stamping, ADR 0018).
  // One switch for the activity lane: the feed below scans it, and each wolfd is told where to write it. Off by default.
  const activityFeedOn = opts.activityFeed === true || /^(1|true|on|yes)$/i.test((env.WORKERD_ACTIVITY_FEED ?? "").trim());
  // Link-only supervises nothing and has no wolfd to write a lane, so the activity feed never runs there.
  const activityFeedActive = activityFeedOn && !linkOnly;
  const supervisor = new Supervisor({
    ...opts,
    env: spawnEnv,
    ...(activityFeedActive ? { activityLaneRoot: join(resolveKbOps(opts, env), "activity") } : {}),
    ...(linkOnly ? { command: ["/bin/false"] } : {}),
    wolves,
    log,
  });
  if (linkOnly) {
    // Unreachable by construction: nothing in workerd calls these in link-only, and a stray call must throw rather than spawn.
    const refuse = (): never => {
      throw new Error("link-only: spawning wolves is disabled");
    };
    supervisor.start = refuse;
    supervisor.addWolf = refuse;
  }
  const linkWolf = (c: Parameters<typeof toLinkWolf>[0]): LinkWolf => toLinkWolf(c, opts.env ?? process.env); // link-only announces below claim nothing
  const wolfNames = (): string[] => (linkOnly ? announce : supervisor.configs().map((c) => c.identity.name));
  let link: HubLink | undefined;
  let kbSync: KbSync | undefined;
  let workCopy: WorkCopySyncLoop | undefined;
  let presence: PresenceReporter | undefined;
  let packRuntime: PackRuntime | undefined;
  let wake: { stop(): void } | undefined;
  let stopAutoUpdate: (() => void) | undefined;
  let closeUpdater: (() => Promise<void>) | undefined;
  let stopChannelCheck: (() => void) | undefined;
  let stopLoad: (() => void) | undefined;
  let bundleVersionNow: () => string | null = () => null;
  let serverUrl = "";
  const relay = new WorkerRelay({ baseUrl: () => serverUrl, send: (f, written) => link?.sendFrame(f, written) ?? false });
  let feed: ReturnType<typeof setInterval> | undefined;
  let activityFeedTimer: ReturnType<typeof setInterval> | undefined;
  let outboxFlusher: OutboxFlusher | undefined;
  let usagePoster: UsagePoster | undefined;
  let limitsPoster: ReturnType<typeof createLimitsPoster> | undefined;
  let kbDirect: KbDirectOptions | undefined;
  let signingTimer: ReturnType<typeof setInterval> | undefined;
  if (hubCfg) {
    const usageOpts = usagePosterConfig(opts);
    if (usageOpts) {
      const usageClient = createV1Client({ baseUrl: hubCfg.hubUrl, token: hubCfg.token });
      const stateDir = opts.configDir ?? workerdConfigDir();
      const readPack = async () => (await usageClient.pack.get()).pack;
      const limits = (limitsPoster = createLimitsPoster({
        machine: hubCfg.hostId,
        wolves: wolfLimitsSource(supervisor),
        postLimits: (body) => usageClient.usage.recordLimits({ body }),
        enabled: async () => hubSummariesEnabled(await readPack().catch(() => null), hubCfg.hostId),
        stateFile: join(stateDir, "limits-posted"),
        log,
      }));
      usagePoster = createUsagePoster({
        ledgerDir: usageOpts.ledgerDir ?? defaultLedgerDir(),
        ...(priceOverride ? { priceOverride } : {}),
        machine: hubCfg.hostId,
        client: usageClient,
        wolves: wolfUsageSource(supervisor, hubCfg.hostId),
        stateFile: join(stateDir, "usage-posted.json"),
        onTick: () => limits.tick(),
        log,
        readPack,
        intervalMs: usageOpts.intervalMs,
      });
    }
    const warning = insecureHubWarning(hubCfg.hubUrl);
    if (warning) log(`[workerd] ${warning}`);
    const kbOps = resolveKbOps(opts, env);
    const outboxPath = opts.outboxDir ?? join(opts.configDir ?? workerdConfigDir(), "outbox");
    const outbox = new Outbox(outboxPath);
    // Work, record and activity items replay over HTTP (contributions stay on the worker link). Started with the link below.
    outboxFlusher = createOutboxFlusher({
      outbox,
      send: httpOutboxSender({ hubUrl: hubCfg.hubUrl, token: hubCfg.token }),
      log,
      intervalMs: opts.outboxFlushMs,
    });
    // The subscribed set is ONLY what the hub registry grants this host (welcome.grantedDomains / grants frames); wolf.yaml domains are
    // never consulted, and nothing syncs before the first welcome.
    const rawLayout = opts.kbMirrorLayout ?? env.WORKERD_KB_LAYOUT ?? "flat";
    if (rawLayout !== "flat" && rawLayout !== "base") throw new Error(`invalid WORKERD_KB_LAYOUT ${JSON.stringify(rawLayout)} (expected flat or base)`);
    const kbLayout: "flat" | "base" = rawLayout;
    const envMirror = envKbMirror(env);
    const badGr = badGroupReadValue(env);
    if (badGr !== undefined) log(`[workerd] WARNING WORKERD_KB_MIRROR_GROUP_READ=${JSON.stringify(badGr.slice(0, 20))} is not "1" or "0": group-read is OFF`);
    const configDir = opts.configDir ?? workerdConfigDir();
    const mirrorDir = opts.kbMirrorDir ?? envMirror.dir ?? join(configDir, "kb-mirror");
    const groupRead = opts.kbMirrorGroupRead ?? envMirror.groupRead;
    if (groupRead) {
      const why = groupReadConflict(mirrorDir, configDir, outboxPath);
      if (why) throw new Error(`group-read KB mirror refused: ${why} (it would expose hub.json or the outbox)`);
    }
    kbSync = new KbSync({
      hubUrl: hubCfg.hubUrl,
      token: hubCfg.token,
      mirrorDir,
      groupRead,
      layout: kbLayout,
      log,
      ...opts.kbSync,
    });
    kbDirect = { mirrorDir, layout: kbLayout, localDomains: () => Object.keys(kbSync!.status()) }; // offline KB reads on /direct/v1 (kb-direct.ts)
    // Pack sync (work-wolfpack-nDYafMa): conditional fetch, cached copy when the hub is down; local.yaml wins over pack.yaml keys.
    // Link-only supervises nothing, so there is no wolf.yaml to generate and nothing to restart: no pack runtime.
    // A wolf the pack newly puts on this machine (wolf add / the console's New wolf) is created and supervised here.
    const addPackWolf = (file: string) => supervisor.addWolf(loadWolfConfig(file).config);
    // The pack config.yaml: the engine path (honours its env override); beside an explicit test configDir, so a test never touches the real one.
    const packConfigFile = packConfigFileFor(opts.configDir);
    const generateWolfYaml = opts.generateWolfYaml ?? /^(1|true|yes|on)$/i.test(env.WORKERD_GENERATE_WOLF_YAML ?? "");
    // The install bundle's prebuilt extensions sit beside workerd.mjs; from a source checkout there are none (override: WORKERD_EXTENSIONS_DIR).
    const bundleExtensions = [env.WORKERD_EXTENSIONS_DIR?.trim(), join(dirname(fileURLToPath(import.meta.url)), "extensions")].find((d) => d && existsSync(d));
    if (!linkOnly)
      packRuntime = createPackRuntime({
        hubUrl: hubCfg.hubUrl,
        token: hubCfg.token,
        stateDir: opts.configDir ?? workerdConfigDir(),
        log,
        onChange: async (pack, prev) => {
          const stateDir = opts.configDir ?? workerdConfigDir();
          // The hub pack's models: reach this machine's config.yaml first, so a wolf created or regenerated below resolves them (pack-models.ts).
          try {
            syncPackModels({ pack, configFile: packConfigFile, stateDir, fresh: isFreshMachine({ generateWolfYaml, wolvesAtStart }), log });
          } catch (e) {
            log(`[workerd] pack models not copied: ${e instanceof Error ? e.message : String(e)}`);
          }
          await supervisor.applyPack({
            stateDir,
            pack,
            prev,
            generate: generateWolfYaml,
            provision: {
              wolvesDir: root,
              defaultMachine: hubCfg.hostId,
              add: addPackWolf,
              ...(bundleExtensions ? { extensionsDir: bundleExtensions } : {}),
              machineModels: () => readPackModels(packConfigFile),
            },
            log,
          });
        },
      });
    // Presence (work-wolfpack-wW99nxl): ONE report frame per machine, sent only when the hub welcome advertised it, so an old hub never sees an unknown frame.
    let presenceOn = false;
    let liveLoadOk = false;
    let loadHistoryOk = false;
    const bundleComponents = readBundleComponents(new URL("./versions.json", import.meta.url), WORKERD_VERSION);
    const updater = createMachineUpdater({
      env,
      subscriptionFile: subscriptionFile(env),
      // The watchdog health-checks the port workerd really listens on (`--port` from a join unit, not only WORKERD_PORT).
      port: opts.port ?? workerdPort(env),
      ownDir: dirname(fileURLToPath(import.meta.url)),
      ...(linkOnly
        ? {}
        : {
            wolves: {
              names: () => supervisor.configs().map((c) => c.identity.name),
              busy: (n) => supervisor.wolfRunning(n),
              drain: (n, request) => supervisor.wolfDrain(n, request),
              undrain: (n, id) => supervisor.wolfUndrain(n, id),
            },
          }),
      log,
    });
    // Root host past the cutover: the bundle updater runs as a root oneshot, so workerd only reads its state from the install root.
    const rootCut = (): boolean =>
      hasRootUpdateUnits() && !linkOnly && pickAdapter(env)?.kind === "systemd-system" && existsSync(join(installRoot(env), "update", "cutover-complete"));
    if (rootCut()) bundleVersionNow = () => currentVersion(installRoot(env));
    if (updater) {
      updater.init();
      closeUpdater = () => updater.close();
      bundleVersionNow = () => updater.runningVersion();
      void updater.resume().catch((e) => log(`[workerd] update resume failed: ${(e as Error).message}`));
      stopAutoUpdate = startAutoUpdate(updater, () => readUpdaterSubscription(subscriptionFile(env)));
    }
    // Read-only channel check (in memory): status.json alone would say "updated" forever. Root hosts past the cutover, and user installs that
    // are not the desktop app or link-only; a user install does not check in source mode or mode off.
    const userCheck = !!updater && !linkOnly && env.WOLFPACK_SINGLE_MAC !== "1";
    const override = userCheck ? manifestOverride(env) : undefined;
    const channelCheck =
      userCheck || rootCut()
        ? startChannelCheck({
            channel: () => readUpdaterSubscription(subscriptionFile(env)).channel,
            manifestUrl: override ? () => override : manifestUrlFor,
            ...(updater ? { enabled: () => !updater.isSource() && readUpdaterSubscription(subscriptionFile(env)).mode !== "off" } : {}),
          })
        : undefined;
    stopChannelCheck = channelCheck?.stop;
    const loadSampler = createLoadSampler();
    // Its own sampler (short window) so the 1 s loop neither repeats CPU nor disturbs the 30 s report's window.
    const liveSampler = createLoadSampler({ minWindowMs: 500 });
    const liveLoad = createLiveLoad({
      sample: () => liveSampler.sampleMachine(),
      sampleLight: (readMemory) => liveSampler.sampleLight(readMemory),
      memoryEveryMs: process.platform === "darwin" ? 10_000 : 0,
      send: (load) => liveLoadOk && link!.sendFrame({ t: "load", load }),
      sendHistory: (points) => loadHistoryOk && link!.sendFrame({ t: "load.history", now: Date.now(), points }),
    });
    liveLoad.start();
    stopLoad = liveLoad.stop;
    // The same ledger the usage poster reads, and only when it runs: a test that injects a hub never reads the real ledger.
    const wolfTokens = usageOpts
      ? createWolfTokens({ ledgerDir: usageOpts.ledgerDir ?? defaultLedgerDir(), ...(priceOverride ? { priceOverride } : {}) })
      : undefined;
    presence = createPresenceReporter({
      hostId: hubCfg.hostId,
      machine: machineName(),
      ...(WORKERD_VERSION ? { version: WORKERD_VERSION } : {}),
      channel: () => readMachineChannel(),
      children: () => supervisor.status(),
      send: (entries, wolves) => link!.sendFrame({ t: "report", entries, wolves }),
      enabled: () => presenceOn,
      ...(opts.presenceEveryMs ? { intervalMs: opts.presenceEveryMs } : {}),
      busy: (n) => supervisor.wolfBusy(n),
      load: (roots) => loadSampler.sample(roots),
      ...(wolfTokens ? { tokens: () => wolfTokens.totals() } : {}),
      transport: (n) => {
        const c = supervisor.configs().find((x) => x.identity.name === n);
        return c ? wolfTransport(c, opts.env ?? process.env) : "api";
      },
      // Key presence (masks only, never values) so the Pack's Keys grid can show it.
      ...(opts.keyFile
        ? {
            keys: () => {
              const k = readKeyPresence(opts.keyFile!, env);
              return packRuntime ? packRuntime.keys(k) : k;
            },
          }
        : {}),
      components: () => bundleComponents,
      updateState: () => {
        const host = machineName();
        const channel = readMachineChannel() ?? null;
        if (updater) {
          const ctx = {
            host,
            current: updater.runningVersion(),
            previous: updater.previous(),
            channel,
            auto: readUpdaterSubscription(subscriptionFile(env)).mode === "auto",
          };
          return channelCheck && !updater.isSource() ? checkedUpdateState(updater.status(), channelCheck.result(), ctx) : toUpdateState(updater.status(), ctx);
        }
        return channelCheck
          ? checkedUpdateState(rootStatus(installRoot(env)), channelCheck.result(), {
              host,
              current: currentVersion(installRoot(env)),
              previous: previousVersion(installRoot(env)),
              channel,
              auto: false,
            })
          : undefined;
      },
    });
    // The machine key is created on first start; the public half goes in every hello.
    const cfgDir = opts.configDir ?? workerdConfigDir();
    // A corrupt or unreadable machine-key.pem is never regenerated (that would silently change the machine's identity): log it and
    // run without a pubkey and without key.set / key.remove.
    let machineKey: Awaited<ReturnType<typeof loadOrCreateMachineKey>> | undefined;
    try {
      machineKey = await loadOrCreateMachineKey(cfgDir);
    } catch (e) {
      log(
        `[workerd] machine key unusable (${(e as Error).message.split("\n")[0]}); key.set and key.remove are off and no public key is sent. Fix or remove machine-key.pem by hand.`,
      );
    }
    const wolfControl: WolfControl = {
      names: () => supervisor.configs().map((c) => c.identity.name),
      status: async (n) => ({ wasActive: supervisor.status().some((s) => s.name === n && s.state === "online"), midReply: await supervisor.wolfBusy(n) }),
      restart: async (n) => ((await supervisor.restartWolf(n)).unconfirmed ? { unconfirmed: true } : undefined),
    };
    // An explicit keys handler wins; otherwise an explicit keyFile gets the file store. Neither = key.set/remove are not advertised.
    const keys: KeyHandler | undefined =
      opts.keys ??
      (opts.keyFile && machineKey
        ? createKeyStore({
            file: opts.keyFile,
            seenFile: join(cfgDir, "key-seen.json"),
            privateKeyPkcs8: machineKey.privateKeyPkcs8,
            checker: new KeyChecker({ fetch: globalThis.fetch as unknown as FetchLike }),
            mode: opts.keyFileMode,
            // Only the Anthropic key feeds the wolves; Deepgram feeds the console, which reads the file itself.
            // Only API-key wolves ever received the key, so only they restart; a plug-in wolf is never touched.
            restartWolvesUsing: async (slot) =>
              slot === "anthropic" && !linkOnly
                ? (await restartWolves(wolfControl, apiWolfNames(supervisor.configs(), opts.env ?? process.env))).data.restarted
                : [],
          })
        : undefined);
    const commands = createCommandRunner({
      log,
      // Each supervised wolf's wolfd log is readable by the wolf's name (never by path: the hub only names a service).
      logSources: () => Object.fromEntries(supervisor.status().map((c) => [c.name, { file: c.logFile }])),
      ...(keys ? { keys, hostId: hubCfg.hostId } : {}),
      ...(updater ? { updater } : {}),
      // Root host past the cutover (setup.sh writes update/cutover-complete once hubd, every wolfd and workerd run from the bundle path): update.run and update.rollback go through the root oneshot.
      ...(rootCut()
        ? {
            rootUpdate: {
              systemctl: execSystemctl,
              stateDir: env.WORKERD_CONFIG_DIR || "/var/lib/workerd-wolves",
              channel: () => readUpdaterSubscription(subscriptionFile(env)).channel,
              drains: () => oneshotDrains(installRoot(env)),
              status: () => rootStatus(installRoot(env)),
              wolvesIdle: async () =>
                !(await Promise.all(supervisor.configs().map((c) => supervisor.wolfBusy(c.identity.name).catch(() => false)))).some(Boolean),
            },
          }
        : {}),
      // subscription.get/set: the channel/mode file this machine's updater reads (subscriptionFile: WOLFPACK_SUBSCRIPTION_FILE, the Mac's release-channel.json,
      // else /var/lib/wolfpack-subscription). Not in the desktop app: its own updater owns the channel. A host without the directory answers not_managed.
      ...(opts.keyFile ? { keyUses: { file: keyUsesFileFor(opts.keyFile) } } : {}),
      ...(env.WOLFPACK_SINGLE_MAC === "1" ? {} : { subscription: { file: subscriptionFile(env) } }),
      ...(canRestartSelf() ? { restartSelf: { stop: () => shutdown(), exit: (code: number) => process.exit(code) } } : {}),
      // Link-only supervises no wolves (they run from their own units), so there is nothing to restart: wolves.restart is not advertised.
      ...(linkOnly
        ? {}
        : {
            wolves: wolfControl,
            observations: { flush: (wolf: string, workId: string) => supervisor.flushObservations(wolf, workId) },
            messages: {
              deliver: (wolf: string, m: { id: string; from: string; text: string }) => supervisor.wolfMessage(wolf, "inbound", m),
              decided: (wolf: string, m: { id: string; decision: "sent" | "declined"; reason?: string }) => supervisor.wolfMessage(wolf, "decided", m),
            },
            send: (a: WolfSendArgs) => supervisor.wolfSend(a),
            loops: {
              run: (wolf: string, a: { workId: string; runId: string; whenBusy: "parallel" | "wait" }) => supervisor.loopRun(wolf, a),
              draft: (wolf: string, a: { domain: string; description: string; current?: Record<string, unknown>; timezone?: string }) =>
                supervisor.loopDraft(wolf, a),
            },
            graduation: {
              busy: (wolf: string, workId: string) => supervisor.graduationBusy(wolf, workId),
              promote: (wolf: string, workId: string) => supervisor.graduationPromote(wolf, workId),
            },
          }),
    });
    link = new HubLink({
      ...hubCfg,
      commands: () => commands.supported(),
      pubkey: () => machineKey?.publicKey,
      onCommand: (c) => commands.handle(c),
      onCommandSent: (c, r) => commands.afterSend(c, r),
      kbRevisions: () => kbSync!.revisions(),
      onWelcome: (w) => {
        kbSync!.applyWelcome(w.grantedDomains);
        presenceOn = w.inventory === true;
        liveLoadOk = w.liveLoad === true;
        loadHistoryOk = w.loadHistory === true;
        void presence?.report();
      },
      onGrants: (d) => kbSync!.setGranted(d),
      onKbChanged: (d, rev, epoch) => kbSync!.notify(d, rev, epoch),
      outbox,
      ackTimeoutMs: opts.ackTimeoutMs,
      onReceipt: (r) => {
        if (!wolfNames().includes(r.wolf)) return log(`[workerd] receipt for ${JSON.stringify(r.wolf.slice(0, 64))} ignored: not a wolf on this host`);
        writeReceiptFile(kbOps, r.wolf, r.name, r.content);
      },
      laptop: opts.laptop,
      wolves: () => (linkOnly ? announce.map((name): LinkWolf => ({ name, domains: [] })) : supervisor.configs().map(linkWolf)),
      log,
      onRelay: (f) =>
        f.t === "req"
          ? relay.handle(f)
          : f.t === "cancel"
            ? relay.cancel(f.id)
            : f.t === "chunk" || f.t === "end"
              ? relay.body(f)
              : relay.hubPause(f.id, f.t === "pause"),
      onWatch: (on) => (on && liveLoadOk ? liveLoad.on() : liveLoad.off()),
      onLinkDown: () => {
        presenceOn = false;
        liveLoadOk = false;
        loadHistoryOk = false;
        liveLoad.off();
        relay.abortAll();
      },
      // A link-only machine runs no wolves of its own, so it reports [] ON PURPOSE: that clears any rows an earlier run of this host left at the hub.
      instances: () =>
        linkOnly
          ? []
          : instancesOf(
              supervisor.configs().map((c) => ({ ...c, workspacesRoot: workspacesRootOf(c.file) })),
              log,
            ),
      onRetired: (names) => log(`[workerd] hub retired wolves: ${names.join(", ")}`),
      ...opts.linkOptions,
    });
    supervisor.onChange((e) => {
      if (e.type === "add") link!.wolfAdded(linkWolf(e.config));
      else link!.wolfRemoved(e.name);
      void presence?.report();
      void link!.reportInstances();
    });
    kbSync.start();
    const wcEnv = env;
    if (opts.workCopy?.enabled ?? /^(1|true|on|yes)$/i.test((wcEnv.WORKERD_WORK_COPY ?? "").trim())) {
      workCopy = startWorkCopySync({
        hubUrl: hubCfg.hubUrl,
        token: hubCfg.token,
        dir: opts.workCopy?.dir ?? (wcEnv.WORKERD_WORK_COPY_DIR?.trim() || join(configDir, "work-copy")),
        everyMs: opts.workCopy?.everyMs ?? (Number(wcEnv.WORKERD_WORK_COPY_EVERY_MS) || undefined),
        log,
      });
    }
    // Link-only: the feed is OFF unless explicitly enabled (opts.feed === true or WORKERD_FEED=1/true/on/yes).
    const feedExplicit = opts.feed === true || /^(1|true|on|yes)$/i.test((env.WORKERD_FEED ?? "").trim());
    const off =
      opts.feed === false
        ? "disabled by options"
        : linkOnly && !feedExplicit
          ? "link-only default (set WORKERD_FEED=1 to enable)"
          : feedDisabledReason(kbOps, env, opts.hubInboxRoot);
    if (off) log(`[workerd] contribution feed off: ${off}`);
    else {
      const warned = new Set<string>();
      const feedOnce = () => void feedContributions(kbOps, wolfNames(), { contribute: (w, c, id) => link!.contribute(w, c, id) }, log, warned);
      feedOnce();
      feed = setInterval(feedOnce, opts.feedIntervalMs ?? 5000);
      feed.unref();
    }
    // Activity lane -> outbox (F12 task 6). OFF unless opts.activityFeed === true or WORKERD_ACTIVITY_FEED=1; a wolfd writes the lane only when WOLFPACK_ACTIVITY_LANE names it.
    if (activityFeedActive) {
      const warnedAct = new Set<string>();
      const actOnce = () => void feedActivity(kbOps, wolfNames(), outbox, log, warnedAct);
      actOnce();
      activityFeedTimer = setInterval(actOnce, opts.feedIntervalMs ?? 5000);
      activityFeedTimer.unref();
    }
    // A pong proves the socket still carries traffic end to end. A roam that kills the old route
    // gets no pong within 1 s, so kickIfDead(1000) reconnects; a pong means the link is fine.
    wake = startWakeMonitor({
      ...opts.wake,
      onWake: (reason) => (log(`[workerd] ${reason}: checking hub link`), reason === "wake" ? link!.kickIfDead() : link!.kickIfDead(1000)),
    });
  }
  // The direct console path (work-wolfpack-Fy45EOA): a supervising workerd creates its local token now, so a console on this machine can
  // read it before the hub ever goes down. Only with a hub (it is the hub's fallback); link-only supervises no wolves, so it has nothing to serve.
  let directToken: (() => string) | undefined;
  if (!linkOnly && hubCfg) {
    const dir = opts.configDir ?? workerdConfigDir();
    try {
      ensureDirectToken(dir, log);
      directToken = () => ensureDirectToken(dir, log);
    } catch (e) {
      log(`[workerd] direct console path off: cannot create its token (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  const signingKey = new SigningKeyHolder(opts.configDir ?? workerdConfigDir(), log);
  if (!linkOnly && hubCfg) {
    // Cache the hub public key (pack `signing`) while online so signed tokens verify with the hub down (signed-auth.ts); retried every 10 min (single flight).
    const refresh = () => void signingKey.refresh({ hubUrl: hubCfg.hubUrl, token: hubCfg.token });
    refresh();
    signingTimer = setInterval(refresh, 10 * 60_000);
    signingTimer.unref();
  }
  const server = new WorkerdServer({
    registry: supervisor,
    bundle: () => bundleVersionNow(),
    ...(directToken ? { directToken } : {}),
    ...(hubCfg ? { signedAuth: { key: () => signingKey.get(), machine: hubCfg.hostId } } : {}),
    log,
    ...(kbDirect ? { kbRead: kbDirect } : {}),
    // A settings save wrote wolf.yaml (color, tiers...): re-read it, refresh workerd's copy and re-announce the wolf (hubd treats wolf.add as an upsert).
    onWolfSettingsSaved: (name) => {
      if (linkOnly) return;
      try {
        const fresh = discoverWolves(root)
          .wolves.map((l) => l.config)
          .find((c) => c.identity.name === name);
        const merged = fresh && supervisor.reloadConfig(fresh); // only the color is taken; the child keeps running on its start-time config
        if (merged) link?.wolfAdded(linkWolf(merged));
      } catch (e) {
        log(`[workerd] re-announce of ${name} after a settings save failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    health: () => ({
      ok: true,
      wolves: supervisor.status(),
      ...(kbSync ? { kb: kbSync.status() } : {}),
      ...(link ? { hub: link.status() satisfies LinkStatus } : {}),
      ...(link && hubCfg ? { hubHostId: hubCfg.hostId } : {}),
    }), // hubHostId: matches this workerd to its entry in hubd's /healthz hosts
  });
  const url = await server.listen(opts.port ?? workerdPort(), opts.host ?? (linkOnly ? env.WORKERD_HOST || "127.0.0.1" : undefined));
  serverUrl = url;
  if (!linkOnly) supervisor.start(); // link-only: never spawn
  link?.start();
  packRuntime?.start();
  outboxFlusher?.start();
  const usageStart = setTimeout(() => usagePoster?.start(), 30_000);
  usageStart.unref();
  /** The normal stop sequence; also what workerd.restart runs before it exits 75. */
  let stopping: Promise<void> | undefined;
  /** Memoized: close(), a SIGTERM and workerd.restart may all ask for it; the sequence runs once and every caller awaits the same run. */
  const shutdown = (): Promise<void> => (stopping ??= doShutdown());
  async function doShutdown(): Promise<void> {
    wake?.stop();
    stopAutoUpdate?.();
    await closeUpdater?.();
    stopChannelCheck?.();
    stopLoad?.();
    presence?.stop();
    packRuntime?.stop();
    kbSync?.stop();
    workCopy?.stop();
    if (feed) clearInterval(feed);
    if (signingTimer) clearInterval(signingTimer);
    if (activityFeedTimer) clearInterval(activityFeedTimer);
    const children = supervisor.stop();
    await outboxFlusher?.stop();
    clearTimeout(usageStart);
    limitsPoster?.stop();
    await usagePoster?.stop();
    await link?.stop();
    await server.close();
    await children;
    for (const w of workServers) await w.close().catch(() => {});
  }
  return {
    url,
    supervisor,
    link,
    kbSync,
    server,
    errors,
    close: shutdown,
  };
}
