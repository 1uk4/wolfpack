import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LocalWorkServerHandle } from "../ports/work-server.js";

export interface WorkServerProcessOptions {
  /** hubd entry (cli.js or hubd.mjs). Default: {@link resolveHubdEntry}. */
  entry?: string;
  host?: string;
  /** How long to wait for the JSON line. Default 30s. */
  startTimeoutMs?: number;
  /** How long to wait after ending stdin before SIGTERM. Default 5s. */
  closeGraceMs?: number;
  env?: NodeJS.ProcessEnv;
}

/** explicit option, then WORKERD_HUBD_ENTRY, then hubd.mjs beside the running bundle, then the repo's packages/hubd/dist/cli.js. */
export function resolveHubdEntry(explicit?: string, env: NodeJS.ProcessEnv = process.env, here: string = dirname(fileURLToPath(import.meta.url))): string {
  if (explicit) return explicit;
  if (env.WORKERD_HUBD_ENTRY) return env.WORKERD_HUBD_ENTRY;
  const beside = [join(here, "hubd.mjs"), join(dirname(process.argv[1] ?? here), "hubd.mjs")].find((p) => existsSync(p));
  if (beside) return beside;
  // packages/workerd/dist/{adapters,...}/x.js -> packages/hubd/dist/cli.js
  let dir = here;
  for (let i = 0; i < 4; i++, dir = dirname(dir)) {
    const p = join(dir, "hubd", "dist", "cli.js");
    if (existsSync(p)) return p;
    const sib = join(dir, "..", "hubd", "dist", "cli.js");
    if (existsSync(sib)) return sib;
  }
  throw new Error("cannot find the hubd entry (set WORKERD_HUBD_ENTRY)");
}

/** Spawn `<entry> work-server --ledger-dir <dir>` and wait for its one JSON line. */
export function startWorkServerProcess(ledgerDir: string, opts: WorkServerProcessOptions = {}): Promise<LocalWorkServerHandle> {
  const entry = resolveHubdEntry(opts.entry, opts.env ?? process.env);
  const args = [entry, "work-server", "--ledger-dir", ledgerDir, "--port", "0", ...(opts.host ? ["--host", opts.host] : [])];
  const child = spawn(process.execPath, args, { stdio: ["pipe", "pipe", "inherit"], env: opts.env ?? process.env, windowsHide: true });
  let exited = false;
  const exitP = new Promise<void>((r) => child.once("exit", () => { exited = true; r(); }));
  const close = async (): Promise<void> => {
    if (exited) return;
    child.stdin.end();
    const grace = new Promise<void>((r) => setTimeout(r, opts.closeGraceMs ?? 5000).unref());
    await Promise.race([exitP, grace]);
    if (!exited) {
      child.kill("SIGTERM");
      await exitP;
    }
  };
  return new Promise((resolve, reject) => {
    let buf = "";
    let settled = false;
    const fail = (e: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void close().catch(() => {});
      reject(e);
    };
    const timer = setTimeout(() => fail(new Error("work server did not report ready in time")), opts.startTimeoutMs ?? 30_000);
    child.once("error", (e) => fail(e));
    child.once("exit", (code) => fail(new Error(`work server exited before it was ready (code ${code})`)));
    child.stdout.on("data", (d: Buffer) => {
      if (settled) return;
      buf += d.toString();
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      try {
        const msg = JSON.parse(buf.slice(0, nl)) as { url?: string; token?: string; error?: { code?: string; message?: string } };
        if (msg.error) return fail(new Error(`work server failed${msg.error.code ? ` (${msg.error.code})` : ""}: ${msg.error.message ?? ""}`));
        if (!msg.url || !msg.token) return fail(new Error("work server printed an unexpected line"));
        settled = true;
        clearTimeout(timer);
        child.removeAllListeners("exit");
        resolve({ url: msg.url, token: msg.token, close });
      } catch {
        fail(new Error("work server printed a non-JSON line"));
      }
    });
  });
}
