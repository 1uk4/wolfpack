/**
 * `hubd work-server`: a work server for a sandbox/dev ledger, run as a child process of wolfd or workerd.
 * Takes the work-writer lock, mints the sandbox owner token, listens, prints ONE JSON line on stdout
 * (`{"url","token","pid"}`, or `{"error":{"code","message"}}` with exit 1) and runs until SIGTERM, SIGINT or stdin EOF.
 * Everything else goes to stderr.
 */
import { existsSync, lstatSync, mkdirSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { acquireWorkWriterLock } from "@wolfpack/engine";
import { createTokenStore } from "../services/auth/auth.js";
import { createHubServer } from "../server.js";

/** Label of the sandbox's own hub token; each start revokes the previous one. */
const SANDBOX_TOKEN_LABEL = "sandbox work server";

interface WorkServerArgs {
  ledgerDir: string;
  host: string;
  port: number;
}

function parseWorkServerArgs(argv: string[]): WorkServerArgs {
  const out: WorkServerArgs = { ledgerDir: "", host: "127.0.0.1", port: 0 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const v = argv[i + 1];
    if (a !== "--ledger-dir" && a !== "--host" && a !== "--port") throw new Error(`work-server: unknown argument ${a}`);
    if (v === undefined) throw new Error(`work-server: ${a} needs a value`);
    i++;
    if (a === "--ledger-dir") out.ledgerDir = resolve(v);
    else if (a === "--host") out.host = v;
    else {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error("work-server: --port must be 0-65535");
      out.port = n;
    }
  }
  if (!out.ledgerDir) throw new Error("work-server: --ledger-dir <dir> is required");
  return out;
}

/** The hub reads work files under `<dataDir>/kb/base`; a snapshot keeps them in `<root>/base`. Link one to the other unless present. */
function linkWorkBase(root: string): void {
  const kbBase = join(root, "kb", "base");
  try {
    lstatSync(kbBase);
    return;
  } catch {
    /* absent: link it */
  }
  if (!existsSync(join(root, "base"))) mkdirSync(join(root, "base", "domains"), { recursive: true });
  mkdirSync(join(root, "kb"), { recursive: true });
  symlinkSync(join("..", "base"), kbBase);
}

export async function workServerMain(argv: string[]): Promise<void> {
  const out = (o: unknown) => process.stdout.write(`${JSON.stringify(o)}\n`);
  console.log = console.error; // the hub logs progress with console.log; stdout carries the one JSON line only
  let lock: ReturnType<typeof acquireWorkWriterLock> | undefined;
  let hub: Awaited<ReturnType<typeof createHubServer>> | undefined;
  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    let status = 0;
    try {
      await hub!.close();
    } catch (e) {
      console.error(e);
      status = 1;
    }
    lock!.release();
    process.exit(status);
  };
  try {
    const args = parseWorkServerArgs(argv);
    linkWorkBase(args.ledgerDir);
    lock = acquireWorkWriterLock(args.ledgerDir); // throws if a live process holds the ledger
    const store = createTokenStore(args.ledgerDir);
    store.revokeWhere((t) => t.label === SANDBOX_TOKEN_LABEL);
    const minted = store.redeem(store.mintPairingCode({ kind: "console" }).code, SANDBOX_TOKEN_LABEL, "console");
    store.setOwner(minted.tokenId, true);
    hub = await createHubServer({ dataDir: args.ledgerDir, writerLock: lock, host: args.host, port: args.port });
    process.on("SIGTERM", () => void stop());
    process.on("SIGINT", () => void stop());
    lock.publish({ url: hub.url, token: minted.token });
    out({ url: hub.url, token: minted.token, pid: process.pid });
  } catch (e) {
    try {
      await hub?.close();
    } catch {
      /* best effort */
    }
    lock?.release();
    const message = e instanceof Error ? e.message : String(e);
    const code = /already has a writer/.test(message) ? "ledger_held" : /^work-server:/.test(message) ? "bad_args" : "start_failed";
    console.error(e instanceof Error ? (e.stack ?? message) : message);
    out({ error: { code, message } });
    process.exit(1);
  }
  process.stdin.on("end", () => void stop()); // the parent died or closed the pipe
  process.stdin.on("close", () => void stop());
  process.stdin.resume();
}
