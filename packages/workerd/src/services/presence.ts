import { request, type ClientRequest, type RequestOptions } from "node:http";
import { performance } from "node:perf_hooks";
import {
  WORKERD_REPORT_EVERY_MS,
  PluginCatalogProviderSchema,
  PresenceThreadSchema,
  type InventoryEntry,
  type PluginCatalogProvider,
  type PresenceThread,
  type PresenceWolfReport,
} from "@wolfpack/protocol";
import type { ChildStatus } from "./supervisor.js";
import { socketOf } from "../adapters/socket.js";
import type { LoadSample } from "./machine-load.js";

const MAX_BODY_BYTES = 64 * 1024;

/** The fields of a wolfd /healthz body the report entries use. */
interface Probed {
  /** Valid thread presence the wolfd listed (F11): only id, focus, waiting, step, task survive; never part of the inventory entry. */
  threads?: PresenceThread[];
  version?: string;
  /** Plug-in providers the wolfd listed (invalid rows dropped). */
  providers?: PluginCatalogProvider[];
  uptimeS?: number;
  lagMs?: number;
  /** The wolfd's own process id (finds the process tree of an adopted wolfd, whose pid the supervisor does not know). */
  pid?: number;
  responseMs: number;
}

/** GET /healthz on a wolfd (http://host:port or unix:/path), timing the round trip. undefined when it does not answer in time with a 200. */
function probeWolfd(url: string, timeoutMs: number): Promise<Probed | undefined> {
  return new Promise((resolve) => {
    const sock = socketOf(url);
    const t0 = performance.now();
    let done = false;
    let req: ClientRequest | undefined;
    // Overall deadline: the socket idle timeout alone lets a dripping response hold the report forever.
    const deadline = setTimeout(() => finish(undefined), timeoutMs);
    const finish = (v: Probed | undefined) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      req?.destroy();
      resolve(v);
    };
    let opts: RequestOptions;
    try {
      opts = sock ? { socketPath: sock, path: "/healthz", timeout: timeoutMs } : { ...hostPort(url), path: "/healthz", timeout: timeoutMs };
    } catch {
      finish(undefined);
      return;
    }
    req = request(opts, (res) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on("data", (c: Buffer) => {
        bytes += c.length;
        if (bytes > MAX_BODY_BYTES) return finish(undefined);
        chunks.push(c);
      });
      res.on("end", () => {
        const responseMs = Math.round(performance.now() - t0);
        if (res.statusCode !== 200) return finish(undefined);
        try {
          const b = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { version?: unknown; uptimeS?: unknown; lag?: { p99Ms?: unknown } };
          const pid = Number(res.headers["x-wolfd-pid"]); // absent on an older wolfd: no process-tree figures
          finish({
            responseMs,
            ...(typeof b.version === "string" && b.version ? { version: b.version.slice(0, 64) } : {}),
            ...(typeof b.uptimeS === "number" && b.uptimeS >= 0 ? { uptimeS: Math.round(b.uptimeS) } : {}),
            ...(typeof b.lag?.p99Ms === "number" && b.lag.p99Ms >= 0 ? { lagMs: Math.round(b.lag.p99Ms) } : {}),
            ...(Number.isInteger(pid) && pid > 0 ? { pid } : {}),
            ...providersOf((b as { providers?: unknown }).providers),
            threads: threadsOf((b as { threads?: unknown }).threads),
          });
        } catch {
          finish(undefined);
        }
      });
      res.on("error", () => finish(undefined));
    });
    req.on("timeout", () => finish(undefined));
    req.on("error", () => finish(undefined));
    req.end();
  });
}

/** The `providers` of a /healthz body: each parsed on its own, invalid ones dropped, at most 8; nothing when none survive. */
function providersOf(raw: unknown): { providers?: PluginCatalogProvider[] } {
  if (!Array.isArray(raw)) return {};
  const out = raw.slice(0, 8).flatMap((p) => {
    const r = PluginCatalogProviderSchema.safeParse(p);
    return r.success ? [r.data] : [];
  });
  return out.length ? { providers: out } : {};
}

/** The thread rows of a /healthz body: each parsed on its own, unknown keys stripped, invalid ones dropped; anything else is []. */
function threadsOf(raw: unknown): PresenceThread[] {
  if (!Array.isArray(raw)) return [];
  const out: PresenceThread[] = [];
  for (const t of raw) {
    const r = PresenceThreadSchema.strip().safeParse(t);
    if (r.success) out.push(r.data);
  }
  return out;
}

function entryFields(p: Probed | undefined): Omit<Probed, "threads" | "pid"> | undefined {
  if (!p) return undefined;
  const { threads: _t, pid: _p, ...rest } = p;
  return rest;
}

function hostPort(url: string): { hostname: string; port: number } {
  const u = new URL(url);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`unsupported scheme ${u.protocol}`);
  return { hostname: u.hostname, port: Number(u.port) || (u.protocol === "https:" ? 443 : 80) };
}

export interface PresenceReporterOptions {
  hostId: string;
  machine: string;
  version?: string;
  /** The machine's release channel; undefined when the subscription file cannot be read. */
  channel: () => "stable" | "main" | undefined;
  children: () => ChildStatus[];
  /** Send the report frame (the services and, for presence, each wolf's probe result). False when the link is not online. */
  send: (entries: InventoryEntry[], wolves: PresenceWolfReport[]) => boolean;
  /** True once the hub's welcome advertised inventory. Nothing is sent before. */
  enabled: () => boolean;
  /** Key presence per slot for the workerd entry (masks only, never values). */
  keys?: () => InventoryEntry["keys"];
  /** The host updater's failed or installing state (services/updater). Absent = not reported. */
  updateState?: () => InventoryEntry["updateState"];
  /** Per-component versions of the running bundle (readBundleComponents); undefined when unknown. */
  components?: () => InventoryEntry["components"];
  /** Whether a turn is running in the named wolf (supervisor.wolfBusy). Absent = busy is not reported. */
  busy?: (name: string) => Promise<boolean>;
  /** A wolf's transport (wolfTransport). Absent = not reported. */
  transport?: (name: string) => "api" | "plugin";
  /** Machine load and each wolf's process-tree memory and CPU (machine-load.ts), given each online wolf's process id. Absent = not reported. */
  load?: (roots: { name: string; pid: number }[]) => Promise<LoadSample>;
  /** Each wolf's tokens over the last 24 h (wolf-tokens.ts). Absent = not reported. */
  tokens?: () => Map<string, NonNullable<InventoryEntry["tokens24h"]>>;
  /** How long a report waits for load before it goes out without it (default 1.5 s). A late sample still warms the sampler for the next report. */
  loadDeadlineMs?: number;
  intervalMs?: number;
  probeTimeoutMs?: number;
  /** How often wolfds are probed between reports; a wolf whose state changed triggers a report at once. Default 1 s (a wolf that finishes starting after the welcome shows online within a second). */
  watchMs?: number;
}

export interface PresenceReporter {
  /** Probe every wolfd and send one report (no-op while not enabled). */
  report(): Promise<void>;
  stop(): void;
}

/** The one presence reporter: probes every wolfd and sends a single report frame (entries plus wolves with name, state, threads) on welcome, on wolf changes, within a second of a wolf changing state, and every intervalMs (default 30 s). A hung wolfd is offline. entries (versions, keys, busy, transport, update state, console row) are still carried for the Pack panel; see decision 0030. */
export function createPresenceReporter(o: PresenceReporterOptions): PresenceReporter {
  const timeoutMs = o.probeTimeoutMs ?? 2_000;
  let running: Promise<void> | undefined;
  let again = false;
  let last = new Map<string, string>();
  let sentSinceEnabled = false;
  async function once(): Promise<void> {
    if (!o.enabled()) return;
    const channel = o.channel();
    const base = { machine: o.machine, ...(channel ? { channel } : {}) };
    const kids = o.children();
    const updateState = o.updateState?.();
    const components = o.components?.();
    const [probed, busy] = await Promise.all([
      Promise.all(kids.map((c) => (c.url && c.state === "online" ? probeWolfd(c.url, timeoutMs) : Promise.resolve(undefined)))),
      Promise.all(kids.map((c) => (o.busy && c.state === "online" ? o.busy(c.name).catch(() => false) : Promise.resolve(false)))),
    ]);
    const roots = kids.flatMap((c, i) => {
      const pid = c.pid ?? probed[i]?.pid;
      return c.state === "online" && pid ? [{ name: c.name, pid }] : [];
    });
    let load: LoadSample | undefined;
    if (o.load) {
      let timer: NodeJS.Timeout | undefined;
      const deadline = new Promise<undefined>((r) => {
        timer = setTimeout(() => r(undefined), o.loadDeadlineMs ?? 1_500);
      });
      try {
        load = await Promise.race([o.load(roots).catch(() => undefined), deadline]);
      } finally {
        clearTimeout(timer);
      }
    }
    let tokens: Map<string, NonNullable<InventoryEntry["tokens24h"]>> | undefined;
    try {
      tokens = o.tokens?.();
    } catch {
      tokens = undefined;
    }
    const entries: InventoryEntry[] = [
      {
        ...base,
        kind: "workerd",
        id: o.hostId,
        ...(o.version ? { version: o.version } : {}),
        uptimeS: Math.round(process.uptime()),
        ...(load?.machine ? { load: load.machine } : {}),
        ...(o.keys ? { keys: o.keys() } : {}),
        ...(updateState ? { updateState } : {}),
        ...(components ? { components } : {}),
      },
      ...kids.map((c, i): InventoryEntry => ({
        ...base,
        kind: "wolfd",
        id: c.name,
        parent: o.hostId,
        ...entryFields(probed[i]),
        ...load?.wolves.get(c.name),
        ...(tokens?.has(c.name) ? { tokens24h: tokens.get(c.name) } : {}),
        ...(busy[i] ? { busy: true } : {}),
        ...(o.transport ? { transport: o.transport(c.name) } : {}),
      })),
    ];
    // Presence: a wolfd that answered its probe is online; one with a url that did not (hung, crashed) is offline. Without a url the
    // supervisor's word stands. Offline wolves carry no threads. Threads come from the wolfd healthz body (F11).
    const wolves = kids.map((c, i): PresenceWolfReport => ({
      name: c.name,
      state: wolfOnline(c, probed[i]) ? "online" : "offline",
      threads: wolfOnline(c, probed[i]) ? (probed[i]?.threads ?? []) : [],
    }));
    last = new Map(wolves.map((w) => [w.name, w.state]));
    sentSinceEnabled = true;
    o.send(entries.slice(0, 128), wolves);
  }
  const wolfOnline = (c: ChildStatus, probed: Probed | undefined): boolean => (c.url ? probed !== undefined && c.state === "online" : c.state === "online");
  const report = (): Promise<void> => {
    if (running) {
      again = true;
      return running;
    }
    running = once()
      .catch(() => {})
      .finally(() => {
        running = undefined;
        if (again) {
          again = false;
          void report();
        }
      });
    return running;
  };
  const timer = setInterval(() => void report(), o.intervalMs ?? WORKERD_REPORT_EVERY_MS);
  timer.unref();
  // Between reports, probe the wolfds and report at once when one changed state (a hung wolfd must not wait up to 30 s to show offline).
  // A wolf turning offline needs two consecutive probes that say so (one slow probe must not flap it); turning online reports at once.
  // Once enabled, the first report goes out on the next tick, so an empty first report (no wolves yet) never leaves a 30 s gap.
  let watching = false;
  const offlineStreak = new Map<string, number>();
  const watch = setInterval(() => {
    if (!o.enabled()) {
      sentSinceEnabled = false;
      return;
    }
    if (watching || running) return;
    if (!sentSinceEnabled) return void report();
    watching = true;
    const kids = o.children();
    void Promise.all(kids.map((c) => (c.url && c.state === "online" ? probeWolfd(c.url, timeoutMs) : Promise.resolve(undefined))))
      .then((probed) => {
        let changed = kids.length !== last.size;
        kids.forEach((c, i) => {
          const now = wolfOnline(c, probed[i]) ? "online" : "offline";
          if (now === last.get(c.name)) return void offlineStreak.delete(c.name);
          if (now === "online") return void (changed = true);
          const n = (offlineStreak.get(c.name) ?? 0) + 1;
          offlineStreak.set(c.name, n);
          if (n >= 2) changed = true;
        });
        if (changed) {
          offlineStreak.clear();
          void report();
        }
      })
      .catch(() => {})
      .finally(() => (watching = false));
  }, o.watchMs ?? 1_000);
  watch.unref();
  return { report, stop: () => (clearInterval(timer), clearInterval(watch)) };
}
