import { execFile } from "node:child_process";
import os from "node:os";

/**
 * `wolfpack runtime migrate [--dry-run] [--revert]`: moves this Mac's stack from the source checkout onto the one bundle update path
 * (the logic lives with the updater in @wolfpack/workerd; this only wires the real LaunchAgents folder, launchd and the channel file).
 */
export async function runtimeMigrate(opts: { dryRun?: boolean; revert?: boolean }, say: (m: string) => void): Promise<number> {
  if (process.platform !== "darwin") {
    say("runtime migrate is for a Mac that runs its stack from launchd; Linux user installs already use the bundle layout");
    return 1;
  }
  const { migrateRuntime, manifestUrlFor, installRoot, launchAgentsDir } = await import("@wolfpack/workerd/updater-migrate");
  const { subscriptionFile } = await import("@wolfpack/client/node");
  const uid = process.getuid?.() ?? 0;
  const r = await migrateRuntime({
    root: installRoot(process.env),
    agentsDir: launchAgentsDir(process.env, os.homedir()),
    subscriptionFile: subscriptionFile(process.env),
    manifestUrl: manifestUrlFor,
    uid,
    ...(opts.dryRun ? { dryRun: true } : {}),
    ...(opts.revert ? { revert: true } : {}),
    say,
    waitMs: 300_000, // labels x verify (45 s) plus the rollback leg and bootstrap retries
    ctl: (args) => new Promise((resolve) => execFile("launchctl", args, { timeout: 20_000 }, (err) => resolve(err ? 1 : 0))),
  });
  say(r.message);
  return r.ok ? 0 : 1;
}
