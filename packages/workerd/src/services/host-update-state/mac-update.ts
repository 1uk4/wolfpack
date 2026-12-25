// update.run on a Mac (decision 0071). A Mac has no systemd: its updater is the launchd agent `com.wolfpack.auto-update`.
// Starting it is `launchctl kickstart gui/<uid>/com.wolfpack.auto-update` (no -k: a run already going is left alone). A kickstart cannot pass
// `--now`, so the request is first written to the updater's `run-now` file (the updater consumes it and runs as a manual update). Progress and
// the result come from the updater's status file, which workerd already reports. Argv only, never a shell; nothing from a request reaches it.
import { execFile, spawn } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

const LABEL = "com.wolfpack.auto-update";
/** The updater drops a request older than this, so a newer click replaces it. */
const FRESH_MS = 2 * 60_000;
/** An `updating` unit older than this belongs to a run that died (same bound as the console's update state). */
const UPDATING_STALE_MS = 30 * 60_000;

type MacExec = (argv: string[]) => Promise<{ code: number; stdout: string; stderr?: string }>;
type MacUpdateResult = { ok: true } | { ok: false; code: "update_failed" | "update_busy"; message: string };
export interface MacUpdate {
  start(): Promise<MacUpdateResult>;
}

/** `launchctl` with this argv, no shell. A failure to run it at all is a non-zero code. */
const execLaunchctl: MacExec = (argv) =>
  new Promise((resolve) => {
    execFile("launchctl", argv, { timeout: 8_000, windowsHide: true }, (err, stdout, stderr) =>
      resolve({
        code: err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0,
        stdout: String(stdout ?? ""),
        stderr: String(stderr ?? ""),
      }),
    );
  });

/** launchd has no gui/<uid> domain at all (no desktop session); it prints this on stderr. */
const NO_DOMAIN = /could not find domain|domain does not support|no such process/i;
/** The domain is live but the agent is not loaded (print exits 113, "Could not find service"). */
const NO_SERVICE = /could not find service/i;

/** A real `node`: WOLFPACK_NODE, this process when it is one (a packaged workerd's execPath is not), else the usual install dirs and PATH. */
export function resolveNode(env: NodeJS.ProcessEnv, execPath = process.execPath, fixedDirs = ["/opt/homebrew/bin", "/usr/local/bin"]): string | undefined {
  const pinned = env.WOLFPACK_NODE?.trim();
  if (pinned && existsSync(pinned)) return pinned;
  if (/^node(\.exe)?$/i.test(path.basename(execPath))) return execPath;
  const dirs = [...(env.PATH ?? "").split(path.delimiter), ...fixedDirs].filter(Boolean);
  return dirs.map((d) => path.join(d, "node")).find((f) => existsSync(f));
}

/**
 * Fallback when the agent is not installed: a fully detached `node auto-update-mac.mjs run` (own process group, unref'd) so it outlives the
 * stack it restarts. It consumes the run-now request like a kicked agent, so the lock and run-now stay the one entry. Output goes to a log
 * next to the status file. Undefined when no runtime or no node is known.
 */
const CHILD_ENV = /^(PATH|HOME|USER|LANG|TMPDIR|STACK_.*|WOLFPACK_.*)$/;
/** Only what the updater needs: no API keys or tokens from the workerd environment reach the detached child. */
const childEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(env).filter(([k]) => CHILD_ENV.test(k)));

export function detachedStarter(
  env: NodeJS.ProcessEnv,
  logDir: string,
  deps: { spawnFn?: typeof spawn; execPath?: string; fixedDirs?: string[] } = {},
): (() => boolean) | undefined {
  const runtime = env.STACK_RUNTIME?.trim();
  const node = runtime ? resolveNode(env, deps.execPath, deps.fixedDirs) : undefined;
  if (!runtime || !node) return undefined;
  return () => {
    let fd: number | undefined;
    try {
      fd = openSync(path.join(logDir, "auto-update-detached.log"), "a", 0o600);
      const c = (deps.spawnFn ?? spawn)(node, [path.join(runtime, "scripts", "auto-update-mac.mjs"), "run"], {
        detached: true,
        stdio: ["ignore", fd, fd],
        cwd: runtime,
        env: childEnv(env),
      });
      // Async spawn failures (ENOENT, EACCES) arrive as an event after we have answered ok; there is nobody to tell, and an unhandled one would crash workerd. The updater status and the log show a run that never started.
      c.on("error", () => {});
      c.unref();
      return true;
    } catch {
      return false;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  };
}

export interface MacUpdateOptions {
  /** Fallback when the agent is not installed (default: detachedStarter from $STACK_RUNTIME). */
  spawnDetached?: () => boolean;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  uid?: number;
  exec?: MacExec;
  runNowFile?: string;
  /** The updater status file (default: next to the run-now file's directory, status.json). */
  statusFile?: string;
  now?: () => number;
}

/** The updater's state dir: WOLFPACK_HOME or ~/.wolfpack, then auto-update/ (the rule the updater script uses). */
const stateDir = (): string => path.join(process.env.WOLFPACK_HOME?.trim() || path.join(homedir(), ".wolfpack"), "auto-update");

/** True when a unit of the updater's status file is `updating` and began recently (a run that died long ago does not block). Never throws. */
async function updaterRunning(file: string, at: number): Promise<boolean> {
  try {
    const s = JSON.parse(await readFile(file, "utf8")) as { units?: Record<string, { state?: string; startedAt?: string }> };
    return Object.values(s.units ?? {}).some((u) => u?.state === "updating" && at - Date.parse(u.startedAt ?? "") < UPDATING_STALE_MS);
  } catch {
    return false;
  }
}

/** Undefined off a Mac or without a user id: the machine then does not advertise the Mac path. */
export function createMacUpdate(o: MacUpdateOptions = {}): MacUpdate | undefined {
  if ((o.platform ?? process.platform) !== "darwin") return undefined;
  const uid = "uid" in o ? o.uid : process.getuid?.();
  if (uid === undefined) return undefined;
  const exec = o.exec ?? execLaunchctl;
  const now = o.now ?? Date.now;
  const target = `gui/${uid}/${LABEL}`;
  const file = o.runNowFile ?? path.join(stateDir(), "run-now");
  const status = o.statusFile ?? path.join(path.dirname(file), "status.json");
  const detached = o.spawnDetached ?? detachedStarter(o.env ?? process.env, path.dirname(file));
  return {
    async start() {
      if (await updaterRunning(status, now())) return { ok: false, code: "update_busy", message: "An update is already running." };
      const printed = await exec(["print", target]);
      let useDetached = false;
      if (printed.code !== 0) {
        const out = `${printed.stdout}\n${printed.stderr ?? ""}`;
        const noSession = NO_DOMAIN.test(out); // nobody signed in: no gui/<uid> domain to look in
        // Agent not installed in a live gui domain: run detached, never as a child of this process (the update restarts it).
        if (!noSession && (NO_SERVICE.test(out) || printed.code === 113) && detached) useDetached = true;
        else
          return {
            ok: false,
            code: "update_failed",
            message: noSession
              ? "The Mac updater cannot be reached: no one is signed in to a desktop session on this machine."
              : "The Mac updater is not turned on on this machine.",
          };
      }
      try {
        await mkdir(path.dirname(file), { recursive: true });
        let at = NaN;
        try {
          at = Number((await readFile(file, "utf8")).trim());
          if (!Number.isFinite(at)) at = (await stat(file)).mtimeMs;
        } catch {
          /* no request yet */
        }
        if (!(now() - at <= FRESH_MS)) {
          const tmp = `${file}.${process.pid}.tmp`;
          await writeFile(tmp, `${now()}\n`, { mode: 0o600 });
          await rename(tmp, file);
        }
      } catch {
        return { ok: false, code: "update_failed", message: "Could not ask the Mac updater to run." };
      }
      if (useDetached) {
        if (detached?.()) return { ok: true };
        await rm(file, { force: true });
        return { ok: false, code: "update_failed", message: "The Mac updater did not start." };
      }
      if ((await exec(["kickstart", target])).code !== 0) {
        await rm(file, { force: true });
        return { ok: false, code: "update_failed", message: "The Mac updater did not start." };
      }
      return { ok: true };
    },
  };
}
