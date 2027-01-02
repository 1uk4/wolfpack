/**
 * The one bundle updater (docs/design/one-update-path.md): check the channel manifest, download, verify, unpack to `<root>/versions/<v>`, switch the
 * `<root>/wolfpack` symlink, then hand the restart AND the health check to the watchdog (watchdog.ts), which runs outside workerd. `resume()` in the
 * new process only reconciles: it acts only when the watchdog died. Phases that outlive workerd's restart are driven by `<root>/update/status.json`.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { compareVersions } from "@wolfpack/client/runtime";
import type { Cmd, ServiceAdapter } from "./adapters.js";
import { UpdateError, download, fetchBundleEntry, inspectTar, unpack, verifyBundle, type Fetch, type ManifestBundle } from "./bundle.js";
import {
  convertIfPlain,
  currentVersion,
  installKind,
  isVerified,
  ownVersionOf,
  previousVersion,
  prune,
  repairLayout,
  safeVersion,
  switchTo,
  switchToPrevious,
  versionDir,
  versionsDir,
} from "./layout.js";
import {
  WATCHDOG_STALE_MS,
  acquireLock,
  idleStatus,
  readStatus,
  updateDir,
  writeStatus,
  type UpdateStatus,
  type UpdateTrigger,
  type WaitingOn,
} from "./status.js";
import { writeWatchdog, type WatchdogConfig } from "./watchdog.js";
import { createFleetDrain, type Look, type Wolves } from "./fleet-drain.js";

export type { RunningWork, Wolves } from "./fleet-drain.js";
export type Channel = "stable" | "main";
export interface Subscription {
  channel: Channel;
  mode: "off" | "button" | "auto";
  runtime: "source" | "bundle";
}

export interface UpdaterDeps {
  root: string;
  adapter: ServiceAdapter;
  manifestUrl: (channel: Channel) => string;
  subscription: () => Subscription;
  /** Stores the channel an explicit channel switch moved to, once the new bundle is healthy. Absent: the switch installs but the stored channel is left alone. */
  saveChannel?: (channel: Channel) => void;
  /** The directory this process runs from (decides source vs bundle, and which version is running). */
  ownDir: string;
  /** Name used for the converted first-run version when the plain dir carries no stamp. */
  fallbackVersion?: string;
  /** Supervised wolves, for the restart policy. Absent (link-only workerd) = nothing to wait for. */
  wolves?: Wolves;
  statusReader?: number;
  waitJob?: string;
  fetch?: Fetch;
  digest?: (url: string) => Promise<string | undefined>;
  /** Starts the restart+watchdog outside this process. Default: the adapter's launchOutside (transient systemd unit / one-shot launchd job). */
  launch?: (cfg: WatchdogConfig) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Everything but the switch and the restarts: check, download, verify, unpack, then stop with state idle. For the root oneshot's --dry-run. */
  dryRun?: boolean;
  /** workerd's own HTTP face, for the watchdog's health check. */
  host?: string;
  port?: number;
  settleMs?: number;
  healthTimeoutMs?: number;
  healthPollMs?: number;
  idleTimeoutMs?: number;
  idlePollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (m: string) => void;
}

interface RunArgs {
  channel?: Channel;
  force?: boolean;
  clearFailed?: boolean;
  trigger?: UpdateTrigger;
}
type RunResult = { ok: true; started: boolean; message?: string } | { ok: false; code: "update_busy" | "update_failed" | "unsupported"; message: string };

const SWITCH_LEASE_SECONDS = 900;
const SOURCE_MESSAGE = "This machine runs from source. Update it with `wolfpack runtime update`.";
/** Failure codes that say nothing about the bundle (network, manifest, a stopped process): auto-update retries after them. */
const TRANSIENT = new Set(["manifest", "network", "downgrade-refused", "interrupted"]);
const IN_JOB = new Set<UpdateStatus["state"]>(["checking", "downloading", "verifying", "installing"]);

export interface Updater {
  /** Starts an update job and answers at once; await `done()` for the end of it. */
  run(a?: RunArgs): RunResult;
  rollback(): RunResult;
  subscribed(channel: Channel): void;
  close(): Promise<void>;
  /** Resolves when the job in flight (if any) has ended. */
  done(): Promise<void>;
  /** Start-up: repairs a broken `wolfpack` link and converts a plain install dir (once). Returns the current version. */
  init(): string | null;
  /** Start-up: settles a job that stopped or could not save its failure, or a dead watchdog's update. Never judges beside a live watchdog. */
  resume(): Promise<void>;
  status(): UpdateStatus | undefined;
  /** The version running in this process's install dir, or null (source mode / plain dir). */
  runningVersion(): string | null;
  /** The version `update.rollback` would go back to; null when there is none. */
  previous(): string | null;
  isSource(): boolean;
}

/** Downloads, verifies and unpacks one manifest bundle into `<root>/versions/<v>` (no switch, no restart). Shared by the updater and `runtime migrate`. */
export async function installBundleEntry(
  root: string,
  entry: ManifestBundle,
  o: {
    fetch?: Fetch;
    digest?: (url: string) => Promise<string | undefined>;
    log?: (m: string) => void;
    step?: (state: "downloading" | "verifying" | "installing", step: string) => void;
  } = {},
): Promise<void> {
  const f = o.fetch ?? fetch;
  if (isVerified(root, entry.version)) return;
  rmSync(versionDir(root, entry.version), { recursive: true, force: true }); // unverified leftovers are never switched to
  o.step?.("downloading", "downloading the bundle");
  const stage = path.join(updateDir(root), "download");
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true, mode: 0o700 });
  const file = path.join(stage, "wolfpack-bundle.tar.gz");
  try {
    await download(entry.url, file, f);
    o.step?.("verifying", "checking the bundle");
    await verifyBundle(file, entry, f, o.digest, o.log);
    await inspectTar(file);
    o.step?.("installing", "unpacking");
    await unpack(file, versionsDir(root), entry.version, entry.version, statSync(file).size);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export function createUpdater(d: UpdaterDeps): Updater {
  const f = d.fetch ?? fetch;
  const now = d.now ?? Date.now;
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = d.log ?? (() => {});
  const idleTimeout = d.idleTimeoutMs ?? 30 * 60_000;
  const idlePoll = d.idlePollMs ?? 10_000;
  const settleMs = d.settleMs ?? 6_000;
  const healthTimeoutMs = d.healthTimeoutMs ?? 60_000;
  const healthPollMs = d.healthPollMs ?? 2_000;
  let job: Promise<void> = Promise.resolve();
  let busy = false;
  let waiter: { channel: Channel; force: () => void } | undefined;
  let holding: { close: () => Promise<void> } | undefined;
  let laidOut = false;

  const isSource = (): boolean => d.subscription().runtime === "source" || installKind(d.root, d.ownDir) === "source";
  const runningVersion = (): string | null => ownVersionOf(d.root, d.ownDir);
  let unsaved: UpdateStatus | undefined;
  let leftover: (() => void) | undefined;
  const set = (patch: Partial<UpdateStatus>) => {
    const written = writeStatus(d.root, patch, now(), d.statusReader);
    unsaved = undefined;
    return written;
  };
  function current(): UpdateStatus | undefined {
    const disk = readStatus(d.root);
    if (unsaved && disk && disk.updatedAt > unsaved.updatedAt) unsaved = undefined;
    return unsaved ?? disk;
  }
  function fail(errorCode: string, error: string): void {
    const patch: Partial<UpdateStatus> = {
      state: "failed",
      step: null,
      error: error.slice(0, 500),
      errorCode,
      pendingIdle: false,
      waitingOn: undefined,
      waitingMore: undefined,
      waitingUntil: undefined,
    };
    try {
      set(patch);
    } catch (e) {
      log(`updater: could not write the failure to status.json: ${(e as Error).message}`);
      unsaved = { ...(readStatus(d.root) ?? idleStatus(now())), ...patch, updatedAt: new Date(now()).toISOString() };
    }
  }

  function lock(): (() => void) | undefined {
    leftover?.();
    return acquireLock(d.root, now());
  }

  /** A channel switch that came up healthy stores its channel (once: the trigger is cleared after). A rollback or failure never reaches here, so the old channel stays. */
  function applyChannelSwitch(): void {
    const st = current();
    if (!d.saveChannel || !st || st.state !== "healthy" || st.trigger !== "channel" || !st.channel) return;
    try {
      if (d.subscription().channel !== st.channel) d.saveChannel(st.channel);
      set({ trigger: null });
    } catch (e) {
      log(`updater: could not store the channel ${st.channel}: ${(e as Error).message}`);
    }
  }

  function init(): string | null {
    if (!laidOut) {
      laidOut = true;
      try {
        const fixed = repairLayout(d.root);
        if (fixed) log(`updater: the wolfpack link was missing or broken; repaired to ${fixed}`);
      } catch (e) {
        log(`updater: could not repair the install layout: ${(e as Error).message}`);
      }
      try {
        convertIfPlain(d.root, d.fallbackVersion ?? "initial");
      } catch (e) {
        log(`updater: could not convert the install dir: ${(e as Error).message}`);
      }
    }
    return currentVersion(d.root);
  }

  const listed = (on: WaitingOn[]) => ({ waitingOn: on.slice(0, 3), waitingMore: Math.max(0, on.length - 3) });
  const waiting = (on: WaitingOn[], interruptsAt?: number, blocked: UpdateStatus["blocked"] = null) =>
    set({
      state: "waiting-idle",
      pendingIdle: true,
      step: "waiting for every wolf to be idle",
      blocked,
      waitJob: d.waitJob,
      ...listed(on),
      waitingUntil: interruptsAt === undefined ? undefined : new Date(interruptsAt).toISOString(),
    });
  const giveUp = (on: WaitingOn[]) => waiting(on, undefined, d.subscription().mode === "off" ? "stays" : "retries");

  /** The restart commands, resolved BEFORE anything is switched. A stub or unknown adapter throws here. */
  function restartCmds(): Cmd[] {
    const units = d.adapter.unitsFor(d.root);
    if (units.length === 0) throw new Error("this machine has no service to restart");
    return d.adapter.restartCommands(units);
  }

  /** Version dirs the watchdog's prune keeps: both ends of this change plus the newest other. */
  function keepList(a: string, b: string | null): string[] {
    const keep = new Set([a, ...(b ? [b] : [])]);
    let others: string[] = [];
    try {
      others = readdirSync(versionsDir(d.root)).filter((n) => !n.startsWith(".") && !keep.has(n));
    } catch {
      /* none */
    }
    others.sort((x, y) => compareVersions(y, x) ?? (x < y ? 1 : -1));
    if (others[0]) keep.add(others[0]);
    return [...keep];
  }

  /** Starts the restart + watchdog outside this process. */
  async function launchWatchdog(to: string, from: string | null, restart: Cmd[]): Promise<{ ok: true } | { ok: false; error: string }> {
    const tag = String(now());
    const unit = `wolfpack-update-${tag}`;
    const host = d.host && d.host !== "0.0.0.0" && d.host !== "::" ? d.host : "127.0.0.1"; // a wildcard bind is not an address to connect to
    const cfg: WatchdogConfig = {
      job: unit,
      root: d.root,
      to,
      from,
      units: d.adapter.unitsFor(d.root),
      restart,
      probe: d.adapter.probe,
      host,
      port: d.port ?? 7141,
      settleMs,
      healthTimeoutMs,
      pollMs: healthPollMs,
      keep: keepList(to, from),
    };
    set({ job: unit }); // the watchdog acts only while the status names ITS launch (a re-run of an old job exits at once)
    if (d.launch) return d.launch(cfg);
    let argv: string[];
    try {
      argv = writeWatchdog(d.adapter.probe.kind === "launchd" ? { ...cfg, jobLabel: unit } : cfg, tag);
    } catch (e) {
      return { ok: false, error: `could not write the watchdog (${(e as Error).message})` };
    }
    const c = d.adapter.launchOutside(unit, argv, path.join(updateDir(d.root), "watchdog.log"));
    return new Promise((resolve) =>
      execFile(c.cmd, c.args, { timeout: 15_000 }, (err, _out, stderr) =>
        resolve(
          err
            ? {
                ok: false,
                error: `could not start the update watchdog: ${String(stderr || err.message)
                  .trim()
                  .slice(0, 200)} (the watchdog logs to ${path.join(updateDir(d.root), "watchdog.log")} on a Mac, the user journal on Linux)`,
              }
            : { ok: true },
        ),
      ),
    );
  }

  /** Points the link at `to`, marks restarting, launches the watchdog; undoes the switch and records the error when the launch fails. */
  async function switchAndRestart(to: string, from: string | null, restart: Cmd[], trigger: UpdateTrigger, startedAt: string): Promise<boolean> {
    switchTo(d.root, to);
    set({
      state: "restarting",
      trigger,
      from,
      to,
      step: "restarting services",
      error: null,
      errorCode: null,
      rolledBack: false,
      pendingIdle: false,
      startedAt,
      waitingOn: undefined,
      waitingMore: undefined,
      waitingUntil: undefined,
    });
    const r = await launchWatchdog(to, from, restart);
    if (!r.ok) {
      if (from) switchTo(d.root, from);
      log(`updater: ${r.error}`);
      set({ state: "failed", step: null, errorCode: "spawn", error: r.error.slice(0, 500) });
    }
    return r.ok;
  }

  async function waitDrained(fleet: ReturnType<typeof createFleetDrain>, first: Look, woken: Promise<void>, stopped: () => boolean): Promise<boolean> {
    let look = first;
    let shown = "";
    while (!stopped()) {
      if (look.ready) return true;
      const now_ = JSON.stringify(look);
      if (now_ !== shown) waiting(look.on, look.interruptsAt);
      shown = now_;
      if (look.expired) {
        giveUp(look.on);
        return false;
      }
      await Promise.race([sleep(idlePoll), woken]);
      if (!stopped()) look = await fleet.look();
    }
    return true;
  }

  const install = (entry: ManifestBundle): Promise<void> =>
    installBundleEntry(d.root, entry, { fetch: f, ...(d.digest ? { digest: d.digest } : {}), log, step: (state, step) => set({ state, step }) });

  async function runJob(a: RunArgs, restart: Cmd[], release: () => void): Promise<void> {
    const trigger: UpdateTrigger = a.trigger ?? (a.channel ? "channel" : "button");
    const stored = d.subscription().channel; // read before anything saves a new channel (runJob starts synchronously from run)
    const channel = a.channel ?? stored;
    const switching = a.channel !== undefined && a.channel !== stored; // only a real channel switch may go to a lower version
    let forced = a.force === true;
    let closed = false;
    let handedOff = false;
    let wake = () => {};
    const woken = new Promise<void>((r) => (wake = r));
    const force = () => {
      forced = true;
      wake();
    };
    const fleet = createFleetDrain({ wolves: d.wolves, now, sleep, limitMs: idleTimeout });
    waiter = { channel, force };
    holding = {
      close: async () => {
        if (handedOff) return;
        closed = true;
        wake();
        await fleet.release();
      },
    };
    try {
      const from = init();
      const startedAt = new Date(now()).toISOString();
      set({
        state: "checking",
        trigger,
        channel,
        from,
        to: null,
        step: "checking the release manifest",
        error: null,
        errorCode: null,
        rolledBack: false,
        pendingIdle: false,
        startedAt,
        blocked: null,
        waitingOn: undefined,
        waitingMore: undefined,
        waitingUntil: undefined,
      });
      const first = await fetchBundleEntry(d.manifestUrl(channel), f);
      if (!first) {
        log(`updater: the ${channel} manifest has no bundle; no update available`);
        set({ state: "idle", step: null, pendingIdle: false });
        return;
      }
      let entry: ManifestBundle = first;
      let waited = false;
      let late: Look | undefined;
      for (let changes = 0; changes < 3;) {
        if (!safeVersion(entry.version)) throw new UpdateError("manifest", "the manifest names an unusable bundle version");
        const cmp = from ? compareVersions(from, entry.version) : -1;
        if (from === entry.version || cmp === 0) {
          set({ state: "idle", to: entry.version, step: null, pendingIdle: false });
          return;
        }
        if (cmp !== null && cmp > 0 && !switching) {
          log(`updater: ${entry.version} is older than ${from}; not going down without a channel switch`);
          // An auto run stays quiet; a button or channel run says why nothing happened.
          if (trigger === "auto") set({ state: "idle", to: entry.version, step: null, error: null, errorCode: null, pendingIdle: false });
          else
            set({
              state: "failed",
              to: entry.version,
              step: null,
              errorCode: "downgrade-refused",
              pendingIdle: false,
              error: `${entry.version} on ${channel} is older than the running ${from}. Switch channel to go down.`,
            });
          return;
        }
        set({ to: entry.version });
        await install(entry);
        if (d.dryRun) {
          set({ state: "idle", to: entry.version, step: "dry run: unpacked and verified; not switched", pendingIdle: false });
          log(`updater: dry run: ${entry.version} is unpacked and verified; the switch and the restarts were skipped`);
          return;
        }
        if (closed) return;
        if (!forced) {
          const first = late ?? (await fleet.look());
          waited ||= !first.ready;
          if (!(await waitDrained(fleet, first, woken, () => forced || closed))) {
            log("updater: wolves stayed busy; the update stays pending");
            return; // waiting-idle with pendingIdle: the next run finishes it
          }
          if (closed) return;
        }
        if (waited) {
          const fresh = await fetchBundleEntry(d.manifestUrl(channel), f);
          // A manifest without a bundle offers nothing newer: keep the verified one.
          if (fresh && fresh.version !== entry.version) {
            log(`updater: a newer release (${fresh.version}) appeared while waiting; using it`);
            entry = fresh;
            late = undefined;
            await fleet.extend(SWITCH_LEASE_SECONDS);
            changes++;
            continue;
          }
        }
        late = forced ? undefined : await fleet.look(SWITCH_LEASE_SECONDS);
        if (closed) return;
        if (!forced && late && !late.ready) {
          waited = true;
          continue; // never restart under a running wolf
        }
        if (forced) await fleet.holdForRestart(SWITCH_LEASE_SECONDS);
        if (closed) return;
        waiter = undefined;
        handedOff = true;
        handedOff = await switchAndRestart(entry.version, from, restart, trigger, startedAt).catch((e: unknown) => {
          handedOff = false;
          throw e;
        });
        return;
      }
      throw new UpdateError("manifest", "the release kept changing while waiting; try again");
    } catch (e) {
      const err = e as Error;
      log(`updater: failed: ${err.message}`);
      fail(e instanceof UpdateError ? e.code : "install", err.message);
    } finally {
      waiter = undefined;
      if (!handedOff) await fleet.release();
      holding = undefined;
      release();
      if (unsaved) leftover = release;
      busy = false;
    }
  }

  /** Common refusals; undefined when a job may start. */
  function refuse(): RunResult | undefined {
    if (isSource()) return { ok: false, code: "unsupported", message: SOURCE_MESSAGE };
    if (busy) return { ok: false, code: "update_busy", message: "an update is already running" };
    const st = readStatus(d.root);
    if (st && (st.state === "restarting" || st.state === "checking-health") && now() - Date.parse(st.updatedAt) < WATCHDOG_STALE_MS)
      return { ok: false, code: "update_busy", message: "an update is restarting this machine and checking its health; wait for it to finish" };
    return undefined;
  }

  function start(a: RunArgs): RunResult {
    if (a.force && waiter && (!a.channel || a.channel === waiter.channel)) {
      waiter.force();
      return { ok: true, started: true };
    }
    const no = refuse();
    if (no) return no;
    let restart: Cmd[];
    try {
      restart = restartCmds();
    } catch (e) {
      return { ok: false, code: "unsupported", message: (e as Error).message };
    }
    const st = current();
    if (a.trigger === "auto" && st && !a.clearFailed && (st.state === "rolled-back" || (st.state === "failed" && !TRANSIENT.has(st.errorCode ?? ""))))
      return { ok: true, started: false, message: "the last update failed and has not been acknowledged" };
    const release = lock();
    if (!release) return { ok: false, code: "update_busy", message: "an update is already running" };
    busy = true;
    const pending = !a.channel && st?.state === "waiting-idle" && st.trigger === "channel" ? st.channel : null;
    job = runJob(pending ? { ...a, channel: pending, trigger: "channel" } : a, restart, release);
    return { ok: true, started: true };
  }

  return {
    run: (a = {}) => start(a),
    rollback() {
      const no = refuse();
      if (no) return no;
      let restart: Cmd[];
      try {
        restart = restartCmds();
      } catch (e) {
        return { ok: false, code: "unsupported", message: (e as Error).message };
      }
      const from = init();
      const to = previousVersion(d.root);
      if (!from || !to || !existsSync(versionDir(d.root, to)) || !isVerified(d.root, to))
        return { ok: false, code: "update_failed", message: "there is no previous version to go back to" };
      const release = lock();
      if (!release) return { ok: false, code: "update_busy", message: "an update is already running" };
      busy = true;
      job = switchAndRestart(to, from, restart, "rollback", new Date(now()).toISOString())
        .then(() => {})
        .catch((e: Error) => fail("install", e.message))
        .finally(() => {
          release();
          if (unsaved) leftover = release;
          busy = false;
        });
      return { ok: true, started: true };
    },
    subscribed(channel) {
      const st = current();
      if (busy || st?.state !== "waiting-idle" || st.trigger !== "channel" || st.channel === channel) return;
      set({
        state: "idle",
        trigger: null,
        to: null,
        step: null,
        pendingIdle: false,
        blocked: null,
        waitingOn: undefined,
        waitingMore: undefined,
        waitingUntil: undefined,
      });
    },
    done: () => job,
    close: async () => {
      await holding?.close();
    },
    init,
    status: () => {
      applyChannelSwitch();
      const st = current();
      const off = d.subscription().mode === "off";
      if (st?.state !== "waiting-idle" || !(st.blocked || (off && !busy))) return st;
      return { ...st, blocked: off ? "stays" : "retries" };
    },
    runningVersion,
    previous: () => {
      const p = previousVersion(d.root);
      return p && existsSync(versionDir(d.root, p)) ? p : null;
    },
    isSource,
    async resume() {
      applyChannelSwitch();
      const st = current();
      if (!busy && st && (unsaved || IN_JOB.has(st.state))) {
        const release = lock();
        if (!release) return;
        try {
          const left = current();
          if (left && (unsaved || IN_JOB.has(left.state))) fail(unsaved?.errorCode ?? "interrupted", unsaved?.error ?? "the update stopped before it finished");
        } finally {
          release();
        }
        return;
      }
      if (busy || !st || (st.state !== "restarting" && st.state !== "checking-health")) return;
      if (now() - Date.parse(st.updatedAt) < WATCHDOG_STALE_MS) return; // the watchdog is alive and judging: never in parallel
      const own = runningVersion();
      if (own && own === st.from && own !== st.to) {
        // The old version is running, but the link may still name the new one (a watchdog that died before switching back): make the link match before recording it.
        if (currentVersion(d.root) !== st.from) switchTo(d.root, st.from);
        set({
          state: "rolled-back",
          rolledBack: true,
          step: null,
          errorCode: "unhealthy",
          error: st.error ?? "the new version did not come up healthy; the previous one is running",
        });
        return;
      }
      if (own && own === st.to && (await d.adapter.isActive(d.adapter.unitsFor(d.root)).catch(() => false))) {
        set({ state: "healthy", step: null, error: null, errorCode: null });
        prune(d.root);
        applyChannelSwitch();
        return;
      }
      // The watchdog died mid-check and this is not a healthy new version: go back with a fresh watchdog.
      let restart: Cmd[] | undefined;
      try {
        restart = restartCmds();
      } catch {
        /* no adapter */
      }
      const back = restart ? switchToPrevious(d.root) : null;
      if (!restart || !back) {
        set({ state: "failed", step: null, errorCode: "watchdog-lost", error: "the update watchdog stopped before the new version was confirmed healthy" });
        return;
      }
      set({ state: "restarting", trigger: "rollback", from: st.to, to: back, step: "going back after a lost watchdog", rolledBack: false });
      const r = await launchWatchdog(back, st.to, restart);
      if (!r.ok) set({ state: "failed", step: null, errorCode: "spawn", error: r.error.slice(0, 500) });
    },
  };
}
