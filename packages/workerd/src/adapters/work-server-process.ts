import { spawnWorkServer } from "@wolfpack/engine";
import { join } from "node:path";
import { resolveEntry, type EntryResolveDeps } from "@wolfpack/engine";
import type { LocalWorkServerHandle } from "../ports/work-server.js";

export interface WorkServerProcessOptions {
  /** hubd entry (cli.js or hubd.mjs). Default: {@link resolveHubdEntry}. */
  entry?: string;
  host?: string;
  /** How long to wait for the JSON line. Default 10s. */
  startTimeoutMs?: number;
  /** How long to wait after ending stdin before SIGTERM. Default 5s. */
  closeGraceMs?: number;
  env?: NodeJS.ProcessEnv;
}

/** explicit option, WORKERD_HUBD_ENTRY, hubd.mjs beside the bundle (desktop), /opt/wolfpack/wolfpack/hubd/hubd.mjs (server install), then the repo's packages/hubd/dist/cli/cli.js. */
export function resolveHubdEntry(explicit?: string, deps: EntryResolveDeps = {}): string {
  const found = resolveEntry(
    {
      explicit,
      envVar: "WORKERD_HUBD_ENTRY",
      beside: ["hubd.mjs", join("hubd", "hubd.mjs")], // desktop layout, then the install bundle layout (hubd/hubd.mjs)
      installed: ["/opt/wolfpack/wolfpack/hubd/hubd.mjs"],
      repo: join("hubd", "dist", "cli", "cli.js"),
    },
    deps,
  );
  if (!found)
    throw new Error("the shared sandbox needs hubd installed to run its work server: set WORKERD_HUBD_ENTRY to hubd.mjs (or packages/hubd/dist/cli/cli.js)");
  return found;
}

/** Spawn `<entry> work-server --ledger-dir <dir>` and wait for its one JSON line (the spawner itself lives in @wolfpack/engine). */
export function startWorkServerProcess(ledgerDir: string, opts: WorkServerProcessOptions = {}): Promise<LocalWorkServerHandle> {
  return spawnWorkServer(resolveHubdEntry(opts.entry, { env: opts.env ?? process.env }), ledgerDir, opts);
}
