/**
 * Sandbox start path: validate the dev root, resolve the redirected roots, get the snapshot ledger served by the ONE
 * local Work server (own it, or attach to the owner's), and prove (fail closed) that nothing outward still points at
 * a live location. A shared sandbox (several wolves, one root) has exactly one work-ledger writer, enforced on disk
 * by the writer lock the work-server child takes (see engine/sandbox/work-writer.ts); workerd normally owns it so it outlives the wolves.
 */
import { join } from "node:path";
import {
  assertLibrarianSandboxed,
  assertSandboxed,
  assertSandboxedPaths,
  SandboxError,
  readWorkServerRunFile,
  requireSnapshotRoot,
  resolveSandbox,
  sandboxEnv,
  type ResolvedSandbox,
  type LocalWorkServerHandle,
} from "@wolfpack/engine";
import { startHubdWorkServer } from "../hub/work-server.js";
import { type KbRoots } from "@wolfpack/kb-store/shared";
import { kb } from "../adapters/kb.js";
const { kbLockFile, ledgerFile, vectorsDir, workLedgerFile } = kb();

export type { LocalWorkServerHandle } from "@wolfpack/engine";
/** Starts the sandbox's work server on `ledgerDir`; the server (hubd's work-server child) takes the writer lock itself. */
export type StartWorkServer = (opts: { ledgerDir: string }) => Promise<LocalWorkServerHandle>;

export interface RunningSandbox {
  resolved: ResolvedSandbox;
  /** WOLF_DEN, KB_OPS, KB_DEN_LOCAL, WORK_ENDPOINT, WORK_TOKEN for the sandboxed wolf. */
  env: Record<string, string>;
  close(): Promise<void>;
}

/** One sandboxed wolf per process: its env patch is process-wide (see {@link patchProcessEnv}). */
let active: string | undefined;

/**
 * Patch process.env with the sandbox env and return a restore function. This is a FALLBACK for code that only
 * reads process.env; code that takes an env (extension context.env, startWolf's env) should use that instead.
 * It does not guard against a second patch: the one-sandbox-per-process rule is enforced by {@link startSandbox}.
 */
export function patchProcessEnv(patch: Record<string, string>): () => void {
  const saved = Object.fromEntries(Object.keys(patch).map((k) => [k, process.env[k]]));
  Object.assign(process.env, patch);
  return () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

/** Everything a librarian's sweep writes besides KB_BASE/KB_OPS: den-local ledgers, vectors and the sweep lock. */
export function librarianRoots(r: ResolvedSandbox): KbRoots & { extra: Record<string, string> } {
  const roots: KbRoots = { kbBase: r.kbBase ?? "", opsRoot: r.kbOps, denLocal: r.kbDenLocal };
  return {
    ...roots,
    extra: { sweepLock: kbLockFile(roots), vectors: vectorsDir(roots), kbLedger: ledgerFile(roots), workLedger: workLedgerFile(roots) },
  };
}

/** Librarian mode needs a KB copy and every path it writes inside the root; anything else is refused. */
export function assertLibrarianResolved(root: string, r: ResolvedSandbox): void {
  const lr = librarianRoots(r);
  assertLibrarianSandboxed(root, { kbBase: r.kbBase, kbOps: r.kbOps, denLocal: r.kbDenLocal, extra: lr.extra });
}

async function pingWorkServer(url: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * The work server for `root`: attach to the live owner's (run file + /healthz), else start one. A live writer that cannot be
 * attached to fails loudly (the child's writer lock refuses a second one); it never starts a second.
 */
async function acquireWorkServer(
  root: string,
  startWorkServer: StartWorkServer,
  ledgerDir: string,
): Promise<{ url: string; token: string; close(): Promise<void> }> {
  const run = readWorkServerRunFile(root);
  if (run && (await pingWorkServer(run.url))) return { url: run.url, token: run.token, close: async () => {} };
  const server = await startWorkServer({ ledgerDir });
  return { url: server.url, token: server.token, close: () => server.close() };
}

export async function startSandbox(root: string, opts: { startWorkServer?: StartWorkServer; librarian?: boolean; wolf?: string }): Promise<RunningSandbox> {
  if (active) throw new SandboxError(`a sandbox (${active}) is already running in this process; one sandboxed wolf per process`);
  requireSnapshotRoot(root);
  const pre = resolveSandbox(root, { wolf: opts.wolf });
  assertSandboxedPaths(root, pre);
  // Librarian mode mutates KB_BASE: only on the sandbox's own KB copy, every path it writes inside the root.
  if (opts.librarian) assertLibrarianResolved(root, pre);
  active = root;
  let server: Awaited<ReturnType<typeof acquireWorkServer>>;
  try {
    server = await acquireWorkServer(root, opts.startWorkServer ?? startHubdWorkServer, pre.workLedgerDir);
  } catch (e) {
    active = undefined;
    throw e;
  }
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    active = undefined;
    await server.close();
  };
  try {
    const resolved = resolveSandbox(root, { workEndpoint: server.url, wolf: opts.wolf });
    assertSandboxed(root, {
      den: resolved.den,
      kbOps: resolved.kbOps,
      kbDenLocal: resolved.kbDenLocal,
      kbBase: resolved.kbBase,
      workEndpoint: resolved.workEndpoint,
    });
    return { resolved, env: sandboxEnv(resolved, server.token), close };
  } catch (e) {
    await close().catch(() => {});
    throw e;
  }
}
