/**
 * The one bundle updater (docs/design/one-update-path.md): check the channel manifest, download, verify, unpack to `<root>/versions/<v>`,
 * switch the `<root>/wolfpack` symlink, restart from a detached process, then (in the NEW process, `resume`) check health and roll back on failure.
 * Phases that outlive workerd's own restart are driven by `<root>/update/status.json`, not by memory.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { compareVersions } from "@wolfpack/client/runtime";
import type { Cmd, ServiceAdapter } from "./adapters.js";
import { UpdateError, download, fetchBundleEntry, inspectTar, unpack, verifyBundle, type Fetch, type ManifestBundle } from "./bundle.js";
import { bundleVersionOf, convertIfPlain, currentVersion, installKind, ownVersionOf, previousVersion, prune, safeVersion, switchTo, switchToPrevious, versionDir, versionsDir } from "./layout.js";
import { acquireLock, readStatus, updateDir, writeStatus, type UpdateStatus, type UpdateTrigger } from "./status.js";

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
  /** The directory this process runs from (decides source vs bundle, and which version is running). */
  ownDir: string;
  /** Name used for the converted first-run version when the plain dir carries no stamp. */
  fallbackVersion?: string;
  /** Supervised wolves, for the restart policy. Absent (link-only workerd) = nothing to wait for. */
  wolves?: { names(): string[]; busy(name: string): Promise<boolean> };
  fetch?: Fetch;
  digest?: (url: string) => Promise<string | undefined>;
  /** Runs these argv lists in a detached process that outlives this one; `watchdog` rolls the symlink back if the new version never reports healthy. */
  spawnDetached?: (cmds: Cmd[], watchdog: { prev: string | null; afterMs: number }) => void;
  idleTimeoutMs?: number;
  idlePollMs?: number;
  healthTimeoutMs?: number;
  healthPollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (m: string) => void;
}

export interface RunArgs {
  channel?: Channel;
  force?: boolean;
  clearFailed?: boolean;
  trigger?: UpdateTrigger;
}
export type RunResult = { ok: true; started: boolean; message?: string } | { ok: false; code: "update_busy" | "update_failed" | "unsupported"; message: string };

export const SOURCE_MESSAGE = "This machine runs from source. Update it with `wolfpack runtime update`.";

export interface Updater {
  /** Starts an update job and answers at once; await `done()` for the end of it. */
  run(a?: RunArgs): RunResult;
  rollback(): RunResult;
  /** Resolves when the job in flight (if any) has ended. */
  done(): Promise<void>;
  /** Called once at start-up: finishes an update that restarted this process (health check, or the record of a rollback). */
  resume(): Promise<void>;
  status(): UpdateStatus | undefined;
  /** The version running in this process's install dir, or null (source mode / plain dir). */
  runningVersion(): string | null;
  isSource(): boolean;
}

const detachedSpawn: NonNullable<UpdaterDeps["spawnDetached"]> = (cmds, wd) => {
  // Own session: the restart keeps running when workerd is stopped by it.
  const q = (x: string) => `'${x.replace(/'/g, `'\\''`)}'`;
  const restart = cmds.map((c) => [c.cmd, ...c.args].map(q).join(" ")).join("; ");
  const child = spawn("sh", ["-c", restart], { detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
  void wd;
};

/** The sh snippet the watchdog runs: only when the status still says restarting/checking-health, point the symlink back and restart. */
export function watchdogScript(root: string, prev: string, restart: Cmd[], afterMs: number): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const status = path.join(root, "update", "status.json");
  const r = restart.map((c) => [c.cmd, ...c.args].map(q).join(" ")).join("; ");
  return `sleep ${Math.ceil(afterMs / 1000)}; if grep -Eq '"state": "(restarting|checking-health)"' ${q(status)} 2>/dev/null; then ln -sfn ${q(path.join("versions", prev))} ${q(path.join(root, "wolfpack"))}; ${r}; fi`;
}

export function createUpdater(d: UpdaterDeps): Updater {
  const f = d.fetch ?? fetch;
  const now = d.now ?? Date.now;
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = d.log ?? (() => {});
  const idleTimeout = d.idleTimeoutMs ?? 30 * 60_000;
  const idlePoll = d.idlePollMs ?? 10_000;
  const healthTimeout = d.healthTimeoutMs ?? 120_000;
  const healthPoll = d.healthPollMs ?? 2_000;
  const spawnDetached =
    d.spawnDetached ??
    ((cmds, wd) => {
      detachedSpawn(cmds, wd);
      if (wd.prev) {
        const child = spawn("sh", ["-c", watchdogScript(d.root, wd.prev, cmds, wd.afterMs)], { detached: true, stdio: "ignore" });
        child.on("error", () => {});
        child.unref();
      }
    });
  let job: Promise<void> = Promise.resolve();
  let busy = false;

  const isSource = (): boolean => d.subscription().runtime === "source" || installKind(d.root, d.ownDir) === "source";
  const runningVersion = (): string | null => ownVersionOf(d.root, d.ownDir);
  const set = (patch: Partial<UpdateStatus>) => writeStatus(d.root, patch, now());

  async function allIdle(): Promise<boolean> {
    if (!d.wolves) return true;
    const names = d.wolves.names();
    return !(await Promise.all(names.map((n) => d.wolves!.busy(n).catch(() => false)))).some(Boolean);
  }

  function restartAndWatch(prev: string | null): void {
    const units = d.adapter.unitsFor(d.root);
    spawnDetached(d.adapter.restartCommands(units), { prev, afterMs: healthTimeout + 30_000 });
  }

  async function waitIdle(force: boolean): Promise<boolean> {
    if (force || (await allIdle())) return true;
    set({ state: "waiting-idle", pendingIdle: true, step: "waiting for every wolf to be idle" });
    const until = now() + idleTimeout;
    while (now() < until) {
      await sleep(idlePoll);
      if (await allIdle()) return true;
    }
    return false;
  }

  async function runJob(a: RunArgs, release: () => void): Promise<void> {
    const trigger: UpdateTrigger = a.trigger ?? (a.channel ? "channel" : "button");
    const sub = d.subscription();
    const channel = a.channel ?? sub.channel;
    try {
      const from = convertIfPlain(d.root, d.fallbackVersion ?? "initial") ?? currentVersion(d.root);
      set({ state: "checking", trigger, channel, from, to: null, step: "checking the release manifest", error: null, rolledBack: false, pendingIdle: false, startedAt: new Date(now()).toISOString() });
      const entry: ManifestBundle = await fetchBundleEntry(d.manifestUrl(channel), f);
      if (!safeVersion(entry.version)) throw new UpdateError("manifest", "the manifest names an unusable bundle version");
      const cmp = from ? compareVersions(from, entry.version) : -1;
      if (from === entry.version || cmp === 0) {
        set({ state: "idle", to: entry.version, step: null, pendingIdle: false });
        return;
      }
      if (cmp !== null && cmp > 0 && !a.channel) {
        set({ state: "idle", to: entry.version, step: null, error: null });
        log(`updater: ${entry.version} is older than ${from}; not going down without a channel switch`);
        return;
      }
      set({ to: entry.version });
      if (!existsSync(path.join(versionDir(d.root, entry.version), "versions.json")) && !existsSync(versionDir(d.root, entry.version))) {
        set({ state: "downloading", step: "downloading the bundle" });
        const stage = path.join(updateDir(d.root), "download");
        rmSync(stage, { recursive: true, force: true });
        mkdirSync(stage, { recursive: true, mode: 0o700 });
        const file = path.join(stage, "wolfpack-bundle.tar.gz");
        try {
          await download(entry.url, file, f);
          set({ state: "verifying", step: "checking the bundle" });
          await verifyBundle(file, entry, f, d.digest);
          await inspectTar(file);
          set({ state: "installing", step: "unpacking" });
          await unpack(file, versionsDir(d.root), entry.version);
        } finally {
          rmSync(stage, { recursive: true, force: true });
        }
        const stamped = bundleVersionOf(versionDir(d.root, entry.version));
        if (stamped && stamped !== entry.version) {
          rmSync(versionDir(d.root, entry.version), { recursive: true, force: true });
          throw new UpdateError("version", "the bundle's own version does not match the manifest");
        }
      }
      if (!(await waitIdle(a.force === true))) {
        log("updater: wolves stayed busy; the update stays pending");
        return; // state stays waiting-idle, pendingIdle true: the next run (button, auto) finishes it
      }
      set({ state: "installing", pendingIdle: false, step: "switching" });
      switchTo(d.root, entry.version);
      set({ state: "restarting", step: "restarting services" });
      restartAndWatch(from);
    } catch (e) {
      const err = e as Error;
      log(`updater: failed: ${err.message}`);
      set({ state: "failed", step: null, error: err.message.slice(0, 500), pendingIdle: false });
    } finally {
      release();
      busy = false;
    }
  }

  function start(a: RunArgs): RunResult {
    if (isSource()) return { ok: false, code: "unsupported", message: SOURCE_MESSAGE };
    if (busy) return { ok: false, code: "update_busy", message: "an update is already running" };
    const release = acquireLock(d.root, now());
    if (!release) return { ok: false, code: "update_busy", message: "an update is already running" };
    const st = readStatus(d.root);
    if (a.trigger === "auto" && st && (st.state === "failed" || st.state === "rolled-back") && !a.clearFailed)
      {
        release();
        return { ok: true, started: false, message: "the last update failed and has not been acknowledged" };
      }
    busy = true;
    job = runJob(a, release);
    return { ok: true, started: true };
  }

  return {
    run: (a = {}) => start(a),
    rollback() {
      if (isSource()) return { ok: false, code: "unsupported", message: SOURCE_MESSAGE };
      if (busy) return { ok: false, code: "update_busy", message: "an update is already running" };
      const release = acquireLock(d.root, now());
      if (!release) return { ok: false, code: "update_busy", message: "an update is already running" };
      try {
        const from = currentVersion(d.root);
        const to = previousVersion(d.root);
        if (!to || !existsSync(versionDir(d.root, to))) {
          return { ok: false, code: "update_failed", message: "there is no previous version to go back to" };
        }
        switchToPrevious(d.root);
        set({ state: "restarting", trigger: "rollback", from, to, step: "restarting services", error: null, rolledBack: false, pendingIdle: false, startedAt: new Date(now()).toISOString() });
        restartAndWatch(from);
        return { ok: true, started: true };
      } finally {
        release();
      }
    },
    done: () => job,
    status: () => readStatus(d.root),
    runningVersion,
    isSource,
    async resume() {
      const st = readStatus(d.root);
      if (!st || (st.state !== "restarting" && st.state !== "checking-health")) return;
      const own = runningVersion();
      if (own && st.from && own === st.from && own !== st.to) {
        // The watchdog (or a crash-restart) put the old version back: record it.
        set({ state: "rolled-back", rolledBack: true, step: null, error: st.error ?? "the new version did not come up healthy" });
        return;
      }
      if (!own || own !== st.to) return;
      set({ state: "checking-health", step: "checking the new version" });
      const until = now() + healthTimeout;
      let healthy = false;
      while (true) {
        if (await d.adapter.isActive(d.adapter.unitsFor(d.root)).catch(() => false)) {
          healthy = true;
          break;
        }
        if (now() >= until) break;
        await sleep(healthPoll);
      }
      if (healthy) {
        set({ state: "healthy", step: null, error: null });
        prune(d.root);
        return;
      }
      if (st.trigger === "rollback") {
        set({ state: "failed", step: null, error: "the previous version did not come up healthy" });
        return;
      }
      const back = switchToPrevious(d.root);
      set({ state: "rolled-back", rolledBack: true, step: null, error: "the new version did not come up healthy; going back" });
      if (back) restartAndWatch(null);
    },
  };
}
