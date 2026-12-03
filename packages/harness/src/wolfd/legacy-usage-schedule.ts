/**
 * One-time cleanup of the retired hourly usage job (launchd label
 * com.wolfpack.usage-ingest). wolfd ingests after finished turns now, so an old
 * Mac still carrying the plist boots it out and deletes it. Idempotent: once the
 * file is gone this does nothing. Never throws.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";

const LABEL = "com.wolfpack.usage-ingest";

export interface LegacyUsageScheduleOptions {
  home?: string;
  platform?: NodeJS.Platform;
  uid?: number;
  /** Runs a command; rejects on a non-zero exit. */
  exec?: (cmd: string, args: string[]) => Promise<unknown>;
  log?: (line: string) => void;
}

const defaultExec = (cmd: string, args: string[]) =>
  new Promise<void>((resolve, reject) => execFile(cmd, args, (err) => (err ? reject(err) : resolve())));

export async function removeLegacyUsageSchedule(opts: LegacyUsageScheduleOptions = {}): Promise<void> {
  const log = opts.log ?? (() => {});
  try {
    if ((opts.platform ?? process.platform) !== "darwin") return;
    const plist = path.join(opts.home ?? os.homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
    if (!fs.existsSync(plist)) return;
    const uid = opts.uid ?? process.getuid?.() ?? 0;
    try {
      await (opts.exec ?? defaultExec)("launchctl", ["bootout", `gui/${uid}/${LABEL}`]);
    } catch {
      // Not loaded (or launchctl unavailable): the file still goes.
    }
    fs.rmSync(plist, { force: true });
    log(`removed the retired hourly usage job (${LABEL})`);
  } catch (e) {
    log(`legacy usage schedule cleanup skipped: ${e instanceof Error ? e.message : String(e)}`);
  }
}
