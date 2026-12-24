/**
 * Service adapters: how a machine restarts what an update replaced. `restartCommands` are run from a detached process (see updater.ts) so the
 * restart survives workerd restarting itself. A systemd --user workerd picks systemd-user and never the root units.
 */
import { execFile } from "node:child_process";
import { homedir } from "node:os";

export type AdapterKind = "launchd" | "systemd-user" | "systemd-system";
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
  /** Whether the units are running now (the health check). */
  isActive(units: string[]): Promise<boolean>;
}

type Run = (cmd: string, args: string[]) => Promise<{ code: number; stdout: string }>;
const exec: Run = (cmd, args) =>
  new Promise((resolve) =>
    execFile(cmd, args, { timeout: 10_000, windowsHide: true }, (err, stdout) =>
      resolve({ code: err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0, stdout: String(stdout ?? "") }),
    ),
  );

export const LAUNCHD_STACK_LABEL = "com.wolfpack.stack";
export const LAUNCHD_WORKERD_LABEL = "com.wolfpack.workerd";
export const SYSTEMD_USER_UNIT = "wolfpack-workerd.service";
const LAUNCHD_CTL = "launchctl";

export function launchdAdapter(uid: number | undefined = process.getuid?.(), run: Run = exec): ServiceAdapter {
  const dom = `gui/${uid}`;
  return {
    kind: "launchd",
    // The stack plist runs hubd/workerd/console together on the owner's Mac; a joined Mac runs only workerd. Whichever is loaded restarts.
    unitsFor: () => [LAUNCHD_STACK_LABEL, LAUNCHD_WORKERD_LABEL],
    restartCommands: (units) => units.map((u) => ({ cmd: LAUNCHD_CTL, args: ["kickstart", "-k", `${dom}/${u}`] })),
    async isActive(units) {
      const prints = await Promise.all(units.map((u) => run(LAUNCHD_CTL, ["print", `${dom}/${u}`])));
      const loaded = prints.filter((p) => p.code === 0);
      return loaded.length > 0 && loaded.every((p) => /state = running/.test(p.stdout));
    },
  };
}

export function systemdUserAdapter(run: Run = exec): ServiceAdapter {
  return {
    kind: "systemd-user",
    unitsFor: () => [SYSTEMD_USER_UNIT],
    restartCommands: (units) => units.map((u) => ({ cmd: "systemctl", args: ["--user", "--no-block", "restart", u] })),
    async isActive(units) {
      return (await Promise.all(units.map(async (u) => (await run("systemctl", ["--user", "is-active", u])).stdout.trim() === "active"))).every(Boolean);
    },
  };
}

/** Root hosts (workerd, wolfd@*, hubd, console). Stub: the systemd-system adapter task fills it in; update.apply keeps working there meanwhile. */
export function systemdSystemAdapter(): ServiceAdapter {
  const no = (): never => {
    throw new Error("the systemd-system adapter is not implemented yet; root hosts update through update.apply");
  };
  return { kind: "systemd-system", unitsFor: () => [], restartCommands: no, isActive: async () => no() };
}

/** Picks by platform and environment. A non-root Linux process is systemd-user, whatever INVOCATION_ID says; only root picks the system adapter. */
export function pickAdapter(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, uid: number | undefined = process.getuid?.()): ServiceAdapter | undefined {
  if (platform === "darwin") return launchdAdapter(uid);
  if (platform !== "linux") return undefined;
  if (uid === 0) return env.INVOCATION_ID ? systemdSystemAdapter() : undefined;
  return env.INVOCATION_ID || env.XDG_RUNTIME_DIR ? systemdUserAdapter() : undefined;
}

/** The default install root: $WOLFPACK_HOME, else the user-install dir (root hosts: /opt/wolfpack). */
export function installRoot(env: NodeJS.ProcessEnv = process.env, uid: number | undefined = process.getuid?.()): string {
  return env.WOLFPACK_HOME?.trim() || (uid === 0 ? "/opt/wolfpack" : `${env.HOME || homedir()}/.local/share/wolfpack`);
}
