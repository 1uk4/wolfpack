import { resolve } from "node:path";
import { SandboxError, assertSandboxedPaths, readWorkServerRunFile, requireSnapshotRoot, resolveSandbox } from "@wolfpack/engine";
import type { SharedWorkServer, StartWorkServer } from "../ports/work-server.js";
import { startWorkServerProcess } from "./work-server-process.js";

export type { SharedWorkServer, StartWorkServer } from "../ports/work-server.js";

async function ping(url: string): Promise<boolean> {
  try {
    return (await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
}

/**
 * Start (own) the single work server of a shared sandbox root. Throws if the root is not a snapshot or a live server
 * already runs (run file + healthz); the child takes the writer lock itself.
 */
export async function startSharedWorkServer(root: string, opts: { startWorkServer?: StartWorkServer } = {}): Promise<SharedWorkServer> {
  requireSnapshotRoot(root);
  const pre = resolveSandbox(root);
  assertSandboxedPaths(root, pre);
  // The hubd child uses --ledger-dir as both lock/run-file root and data dir; for a snapshot layout.ts sets ledgerDir = root, so
  // every readWorkServerRunFile(root) reader (wolfd, cli, here) finds the file. Fail closed if that ever changes.
  if (resolve(pre.workLedgerDir) !== resolve(pre.root))
    throw new SandboxError(`work ledger dir ${pre.workLedgerDir} differs from the sandbox root ${pre.root}`);
  const run = readWorkServerRunFile(root);
  if (run && (await ping(run.url))) throw new SandboxError(`the work ledger in ${root} already has a running work server (${run.url}); not starting a second`);
  const start: StartWorkServer = opts.startWorkServer ?? (({ ledgerDir }) => startWorkServerProcess(ledgerDir));
  const s = await start({ ledgerDir: pre.workLedgerDir });
  return { url: s.url, close: s.close };
}
