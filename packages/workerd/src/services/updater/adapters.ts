/**
 * Service adapters: how a machine restarts what an update replaced. The restart and the health watchdog run OUTSIDE workerd (`launchOutside`),
 * so they survive workerd restarting itself. A systemd --user workerd picks systemd-user and never the root units.
 */
import { execFile, execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

type AdapterKind = "launchd" | "systemd-user" | "systemd-system";
export interface Cmd {
  cmd: string;
  args: string[];
}
export interface ServiceAdapter {
  kind: AdapterKind;
  /** The service units this machine restarts for an update. */
  unitsFor(root: string): string[];
  /** The argv lists that restart `units`, in order. */
  restartCommands(units: string[]): Cmd[];
  /** Whether the units are running now. */
  isActive(units: string[]): Promise<boolean>;
  /**
   * The command that starts `argv` outside workerd's process tree and cgroup, so it survives the restart it performs: a transient systemd --user
   * unit, or a one-shot launchd job. `unit` names it (wolfpack-update-<ts>).
   */
  launchOutside(unit: string, argv: string[], logFile?: string): Cmd;
  /** What the watchdog needs to probe the units after the restart (see watchdog.ts). */
  probe: { kind: "systemd-user" | "systemd-system" | "launchd"; dom?: string };
}

type Run = (cmd: string, args: string[]) => Promise<{ code: number; stdout: string }>;
const exec: Run = (cmd, args) =>
  new Promise((resolve) =>
    execFile(cmd, args, { timeout: 10_000, windowsHide: true }, (err, stdout) =>
      resolve({ code: err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0, stdout: String(stdout ?? "") }),
    ),
  );

const LAUNCHD_STACK_LABEL = "com.wolfpack.stack";
const LAUNCHD_WORKERD_LABEL = "com.wolfpack.workerd";
export const LAUNCHD_AUTO_UPDATE_LABEL = "com.wolfpack.auto-update";
/** The agents an update restarts, and the ones `runtime migrate` rewrites (one list for both). */
export const LAUNCHD_SERVICE_LABELS: readonly string[] = [LAUNCHD_STACK_LABEL, LAUNCHD_WORKERD_LABEL];
const SYSTEMD_USER_UNIT = "wolfpack-workerd.service";
const LAUNCHD_CTL = "launchctl";

function launchdAdapter(uid: number | undefined = process.getuid?.(), run: Run = exec): ServiceAdapter {
  const dom = `gui/${uid}`;
  return {
    kind: "launchd",
    // The stack plist runs hubd/workerd/console together on the owner's Mac; a joined Mac runs only workerd. Whichever is loaded restarts.
    unitsFor: () => [...LAUNCHD_SERVICE_LABELS],
    restartCommands: (units) => units.map((u) => ({ cmd: LAUNCHD_CTL, args: ["kickstart", "-k", `${dom}/${u}`] })),
    async isActive(units) {
      const prints = await Promise.all(units.map((u) => run(LAUNCHD_CTL, ["print", `${dom}/${u}`])));
      const loaded = prints.filter((p) => p.code === 0);
      return loaded.length > 0 && loaded.every((p) => /state = running/.test(p.stdout));
    },
    // A submitted job is its own job in the gui domain: restarting the stack job does not take it down (a plain detached child stays in the stack job's process group).
    launchOutside: (unit, argv, logFile) => ({
      cmd: LAUNCHD_CTL,
      args: ["submit", "-l", unit, ...(logFile ? ["-o", logFile, "-e", logFile] : []), "--", ...argv],
    }),
    probe: { kind: "launchd", dom },
  };
}

export function systemdUserAdapter(run: Run = exec): ServiceAdapter {
  return {
    kind: "systemd-user",
    unitsFor: () => [SYSTEMD_USER_UNIT],
    // reset-failed first: a broken new version crash-loops into the unit's start limit, and `restart` is refused on a start-limited unit, so the
    // rollback restart would never bring the previous version back.
    // Same shape as the system adapter: reset-failed then restart, unit by unit.
    restartCommands: (units) =>
      units.flatMap((u) => [
        { cmd: "systemctl", args: ["--user", "reset-failed", u] },
        { cmd: "systemctl", args: ["--user", "--no-block", "restart", u] },
      ]),
    async isActive(units) {
      return (await Promise.all(units.map(async (u) => (await run("systemctl", ["--user", "is-active", u])).stdout.trim() === "active"))).every(Boolean);
    },
    // KillMode=control-group kills every process in workerd's unit; a transient unit is a separate cgroup.
    launchOutside: (unit, argv) => ({ cmd: "systemd-run", args: ["--user", `--unit=${unit}`, "--collect", "--quiet", "--", ...argv] }),
    probe: { kind: "systemd-user" },
  };
}

const SYSTEM_HUBD_UNIT = "hubd.service";
const SYSTEM_WORKERD_UNIT = "workerd-wolves.service";
/** The root oneshot (deploy/update/wolfpack-update@.service). Its instances are exactly these two; polkit allows nothing else. */
export const ROOT_UPDATE_INSTANCES = ["run", "rollback"] as const;
export const rootUpdateUnit = (instance: (typeof ROOT_UPDATE_INSTANCES)[number]): string => `wolfpack-update@${instance}.service`;
const WOLF_NAME = /^[a-z0-9][a-z0-9-]*$/;

/** Wolf names on a root host: the directories under /etc/wolfpack/wolves (what workerd-wolves supervises). */
function listRootWolves(dir = "/etc/wolfpack/wolves"): string[] {
  try {
    return readdirSync(dir)
      .filter((n) => WOLF_NAME.test(n))
      .sort();
  } catch {
    return [];
  }
}

/**
 * Root hosts: hubd, every wolfd@<name>, then workerd-wolves LAST (its restart ends the workerd that asked; the oneshot is outside it). Restarts run
 * one after another (blocking `systemctl restart`, never --no-block): the production server has one CPU. launchOutside starts the root oneshot
 * through polkit (router/commands.ts); the watchdog runs INSIDE that oneshot (root-oneshot.ts), so launchOutside is never used.
 */
export function systemdSystemAdapter(run: Run = exec, wolves: () => string[] = () => listRootWolves()): ServiceAdapter {
  return {
    kind: "systemd-system",
    unitsFor: () => [
      SYSTEM_HUBD_UNIT,
      ...wolves()
        .filter((n) => WOLF_NAME.test(n))
        .map((n) => `wolfd@${n}.service`),
      SYSTEM_WORKERD_UNIT,
    ],
    // reset-failed first: a new version's unit that crash-looped hits the start limit ("Start request repeated too quickly"), and without it the
    // restart back onto the old version would be refused too (found by the update proof).
    restartCommands: (units) =>
      units.flatMap((u) => [
        { cmd: "systemctl", args: ["--no-ask-password", "reset-failed", u] },
        { cmd: "systemctl", args: ["--no-ask-password", "restart", u] },
      ]),
    async isActive(units) {
      return (await Promise.all(units.map(async (u) => (await run("systemctl", ["is-active", u])).stdout.trim() === "active"))).every(Boolean);
    },
    launchOutside: () => {
      throw new Error("a root host's update runs in the root oneshot that workerd starts through polkit (services/updater/request.ts), not from here");
    },
    probe: { kind: "systemd-system" },
  };
}

/**
 * True when this process is a unit of a systemd USER manager: that manager creates `$XDG_RUNTIME_DIR/systemd`. A system unit (the servers run workerd
 * as `User=workerd` under workerd.service) has INVOCATION_ID too but no XDG_RUNTIME_DIR, so it is never taken for a user unit. It must also BE a
 * unit (INVOCATION_ID) and the wolfpack-workerd.service user unit must exist: a hand-run workerd in a login session gets no adapter.
 */
export function inUserManager(
  env: NodeJS.ProcessEnv = process.env,
  exists: (p: string) => boolean = existsSync,
  unitExists: () => boolean = userUnitExists,
): boolean {
  const x = env.XDG_RUNTIME_DIR;
  return !!env.INVOCATION_ID && !!x && path.isAbsolute(x) && exists(path.join(x, "systemd")) && unitExists();
}
function userUnitExists(): boolean {
  try {
    execFileSync("systemctl", ["--user", "cat", SYSTEMD_USER_UNIT], { stdio: "ignore", timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

/** Picks by platform and environment. On Linux: a user-manager process is systemd-user; any other systemd unit (or root) is the system adapter, never systemd-user. */
export function pickAdapter(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.(),
  exists: (p: string) => boolean = existsSync,
  unitExists?: () => boolean,
): ServiceAdapter | undefined {
  if (platform === "darwin") return launchdAdapter(uid);
  if (platform !== "linux") return undefined;
  if (inUserManager(env, exists, unitExists)) return systemdUserAdapter();
  if (env.INVOCATION_ID || uid === 0) return systemdSystemAdapter(); // root hosts
  return undefined;
}

/**
 * The install root. Order: WOLFPACK_INSTALL_ROOT (tests, proofs); a root host's /opt/wolfpack (uid 0, or a system-manager unit such as workerd's
 * non-root `User=` service: INVOCATION_ID and not a user-manager unit; never WOLFPACK_HOME there, it is the pack state dir); WOLFPACK_HOME; the user-install dir.
 */
export function installRoot(
  env: NodeJS.ProcessEnv = process.env,
  uid: number | undefined = process.getuid?.(),
  exists?: (p: string) => boolean,
  unitExists?: () => boolean,
  platform: NodeJS.Platform = process.platform,
): string {
  const explicit = env.WOLFPACK_INSTALL_ROOT?.trim();
  if (explicit) return explicit;
  if (platform === "linux" && uid !== 0 && env.INVOCATION_ID && !inUserManager(env, exists, unitExists)) return "/opt/wolfpack";
  return env.WOLFPACK_HOME?.trim() || (uid === 0 ? "/opt/wolfpack" : `${env.HOME || homedir()}/.local/share/wolfpack`);
}
