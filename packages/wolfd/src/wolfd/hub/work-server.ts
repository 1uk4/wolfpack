/**
 * The sandbox's default work server: hubd's `work-server` child process (the same one workerd spawns), started on the sandbox
 * root. The child takes the work-writer lock, publishes the run file and exits when its stdin closes, so closing the handle (or
 * wolfd dying) never leaves it behind.
 */
import { resolveEntry, spawnWorkServer, type EntryResolveDeps } from "@wolfpack/engine";
import { join } from "node:path";
import type { StartWorkServer } from "../workspace/sandbox.js";

const NEEDS_HUBD = "the sandbox needs hubd to run its work server: set WOLFD_HUBD_ENTRY to hubd.mjs (or packages/hubd/dist/cli/cli.js)";

/**
 * WOLFD_HUBD_ENTRY, hubd.mjs beside the bundle, hubd.mjs one level up (desktop: runtime/wolfd/wolfd.mjs, runtime/hubd.mjs),
 * ../hubd/hubd.mjs (install bundle), /opt/wolfpack/wolfpack/hubd/hubd.mjs (server install), then the repo's packages/hubd/dist/cli/cli.js.
 */
export function resolveHubdEntry(deps: EntryResolveDeps = {}): string {
  const found = resolveEntry(
    {
      envVar: "WOLFD_HUBD_ENTRY",
      beside: ["hubd.mjs", join("..", "hubd.mjs"), join("..", "hubd", "hubd.mjs")],
      installed: ["/opt/wolfpack/wolfpack/hubd/hubd.mjs"],
      repo: join("hubd", "dist", "cli", "cli.js"),
    },
    deps,
  );
  if (!found) throw new Error(NEEDS_HUBD);
  return found;
}

export const startHubdWorkServer: StartWorkServer = async ({ ledgerDir }) => {
  const entry = resolveHubdEntry();
  process.stderr.write(`[wolfd] sandbox work server: ${entry}\n`);
  try {
    return await spawnWorkServer(entry, ledgerDir);
  } catch (e) {
    if (/Cannot find module/.test(e instanceof Error ? e.message : String(e))) throw new Error(NEEDS_HUBD, { cause: e });
    throw e;
  }
};
