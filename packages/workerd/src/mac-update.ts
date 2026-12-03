// update.run on a Mac (decision 0071). A Mac has no systemd: its updater is the launchd agent `com.wolfpack.auto-update`.
// Starting it is `launchctl kickstart gui/<uid>/com.wolfpack.auto-update` (no -k: a run already going is left alone). A kickstart cannot pass
// `--now`, so the request is first written to the updater's `run-now` file (the updater consumes it and runs as a manual update). Progress and
// the result come from the updater's status file, which workerd already reports. Argv only, never a shell; nothing from a request reaches it.
import { execFile } from "node:child_process";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

const LABEL = "com.wolfpack.auto-update";
/** The updater drops a request older than this, so a newer click replaces it. */
const FRESH_MS = 2 * 60_000;

export type MacExec = (argv: string[]) => Promise<{ code: number; stdout: string }>;
export type MacUpdateResult = { ok: true } | { ok: false; code: "update_failed"; message: string };
export interface MacUpdate {
  start(): Promise<MacUpdateResult>;
}

/** `launchctl` with this argv, no shell. A failure to run it at all is a non-zero code. */
export const execLaunchctl: MacExec = (argv) =>
  new Promise((resolve) => {
    execFile("launchctl", argv, { timeout: 8_000, windowsHide: true }, (err, stdout) => resolve({ code: err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0, stdout: String(stdout ?? "") }));
  });

export interface MacUpdateOptions {
  platform?: NodeJS.Platform;
  uid?: number;
  exec?: MacExec;
  runNowFile?: string;
  now?: () => number;
}

/** The updater's state dir: WOLFPACK_HOME or ~/.wolfpack, then auto-update/ (the rule the updater script uses). */
const stateDir = (): string => path.join(process.env.WOLFPACK_HOME?.trim() || path.join(homedir(), ".wolfpack"), "auto-update");

/** Undefined off a Mac or without a user id: the machine then does not advertise the Mac path. */
export function createMacUpdate(o: MacUpdateOptions = {}): MacUpdate | undefined {
  if ((o.platform ?? process.platform) !== "darwin") return undefined;
  const uid = o.uid ?? process.getuid?.();
  if (uid === undefined) return undefined;
  const exec = o.exec ?? execLaunchctl;
  const now = o.now ?? Date.now;
  const target = `gui/${uid}/${LABEL}`;
  const file = o.runNowFile ?? path.join(stateDir(), "run-now");
  return {
    async start() {
      if ((await exec(["print", target])).code !== 0) return { ok: false, code: "update_failed", message: "The Mac updater is not turned on on this machine." };
      try {
        await mkdir(path.dirname(file), { recursive: true });
        let at = NaN;
        try {
          at = Number((await readFile(file, "utf8")).trim());
          if (!Number.isFinite(at)) at = (await stat(file)).mtimeMs;
        } catch { /* no request yet */ }
        if (!(now() - at <= FRESH_MS)) {
          const tmp = `${file}.${process.pid}.tmp`;
          await writeFile(tmp, `${now()}\n`, { mode: 0o600 });
          await rename(tmp, file);
        }
      } catch {
        return { ok: false, code: "update_failed", message: "Could not ask the Mac updater to run." };
      }
      if ((await exec(["kickstart", target])).code !== 0) {
        await rm(file, { force: true });
        return { ok: false, code: "update_failed", message: "The Mac updater did not start." };
      }
      return { ok: true };
    },
  };
}
