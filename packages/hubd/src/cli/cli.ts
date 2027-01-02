#!/usr/bin/env node
/** hubd CLI: `hubd serve` and `hubd dev`. Clients authenticate with device tokens (`hubd pair`); the old HUBD_API_KEY is no longer supported (serve/dev refuse to start while it is set). */
import { helperFingerprint } from "@wolfpack/client/runtime";
import { installCrashGuard } from "@wolfpack/engine/crash-guard";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createTokenStore, PAIRING_TTL_MS } from "../services/auth/auth.js";
import { cleanOrphans, overLimit } from "../services/work/work-orphans.js";
import { formatWorkCompact, workCompact } from "../services/work/work-compact.js";
import { formatKbRetireReport, kbRetire, KbRetirePartialError } from "../services/kb/kb-retire.js";
import { assertDataOwner, loadOrCreateHelperKey, newHelperKey, readHelperKey } from "../adapters/helper-key.js";
import { createHelperStore } from "../services/helpers/helper-store.js";
import { exportHub, importHub } from "../services/export/export.js";
import { normalizeConsoleUrl } from "../server/pages/pair-page.js";
import { hubdPort } from "@wolfpack/client/node";
import { createHubServer } from "../server.js";
import { parseRebuildArgs, runRebuildCli, type RebuildCliArgs } from "./rebuild-cli.js";
import { DEFAULT_CURATOR_POLL_MS, loadCuratorPlugins, type CuratorOptions } from "../services/curator/curator.js";
import { assertSocketPath, parseSocketMode } from "../server/socket.js";
import { startSdNotify } from "../adapters/sd-notify.js";
import { assertNotLiveMirror, assertSafeDevDataDir, defaultDevDataDir, snapshotState, takeSnapshot } from "./snapshot.js";

export interface CliArgs {
  command: "serve" | "dev" | "export" | "import" | "pair" | "tokens" | "work-orphans" | "kb-retire" | "work-compact" | "rebuild" | "work-server" | "helper";
  helper?: { sub: "code" | "fingerprint" | "public-key" | "list" | "revoke" | "new-key"; id?: string };
  /** work-server: its flags, parsed in work-server.ts. */
  workServerArgv?: string[];
  /** rebuild: the parsed sub-command (see rebuild-cli.ts). */
  rebuild?: RebuildCliArgs;
  /** kb-retire: entry ids to retire. */
  retireIds?: string[];
  dryRun?: boolean;
  /** work-orphans: actually append the deletes (default is a dry run). */
  apply?: boolean;
  /** work-orphans: allow --apply over the safety limit. */
  force?: boolean;
  /** pair: what the code is for. */
  kind?: "worker" | "console" | "browser";
  hostId?: string;
  /** pair --signed: the redeemed pairing also returns a hub-signed token. */
  signed?: boolean;
  /** pair: device label recorded on the token (default for browser: `Browser <date>`). */
  label?: string;
  /** pair: base URL the phone/browser reaches (the hub, or the console when --console-url is set on serve) for the QR code. Env HUBD_PUBLIC_URL when unset. */
  url?: string;
  /** serve/dev: the console base URL the pairing page redirects to (token in the URL fragment). Env HUBD_CONSOLE_URL when unset. */
  consoleUrl?: string;
  /** tokens: list | revoke */
  sub?: "list" | "revoke" | "owner";
  /** pair --owner: the token is an owner. tokens owner <id> --unset: clear the flag. */
  owner?: boolean;
  unset?: boolean;
  /** tokens revoke: the token id. */
  tokenId?: string;
  /** tokens owner --token-file <path>: a JSON file with the token's `token` secret; that token (found by hash) becomes an owner. */
  tokenFile?: string;
  /** export: output tar. import: input tar. */
  out?: string;
  in?: string;
  dataDir?: string;
  port: number;
  host: string;
  /** serve: listen on this unix socket instead of TCP (behind a reverse proxy). Env HUBD_SOCKET when unset. Exclusive with --port/--host. */
  socket?: string;
  /** serve: socket file mode, octal, no world bits. Default 0660. Env HUBD_SOCKET_MODE when unset. */
  socketMode?: number;
  /** True when --port or --host was given (so --socket can refuse the mix). */
  tcpExplicit?: boolean;
  snapshot?: string;
  allowNetwork: boolean;
  /** One-time registry seed sources (explicit; used only while the registry file does not exist). */
  seedDomains?: string;
  seedWolves: string[];
}

/** Strict: `localhost`, `::1`/`[::1]`, or a dotted-quad 127.x.y.z with every octet <= 255. DNS names such as 127.evil.com are NOT loopback. */
export const isLoopback = (h: string): boolean => {
  if (h === "localhost" || h === "::1" || h === "[::1]") return true;
  if (!/^127(\.\d{1,3}){3}$/.test(h)) return false;
  return h.split(".").every((o) => Number(o) <= 255);
};

const USAGE = `usage:
  hubd serve --data-dir <dir> [--port N] [--host 127.0.0.1 | --socket /abs/path.sock [--socket-mode 0660]] [--console-url <url>] [--seed-domains <domains.yaml>] [--seed-wolf <wolf.yaml>]...
  hubd dev --snapshot <host> [--data-dir <dir>] [--port N] [--allow-network]    pull a read-only copy of <host>, then serve it
  hubd dev --data-dir <dir> [--port N]                        re-serve an earlier snapshot (no pull)
  hubd export --data-dir <dir> --out <file.tar>               write the hub state + manifest (hub must be stopped; creates run/ in <dir> to take the locks, so <dir> must be writable)
  hubd import --data-dir <dir> --in <file.tar>                restore into a missing or empty dir
  hubd pair --kind worker|console|browser [--host-id <id>] [--url <base>] [--label <device>] [--signed] --data-dir <dir>
                                                              print a single-use pairing code (valid 10 minutes) for that kind of device (--host-id: required for worker, forbidden otherwise); the device trades it at POST /v1/pair for a token.
                                                              browser: also prints a QR code for <url>/pair?code=<code> (<url>/#/pair?code=<code>, the console's own pair page, when HUBD_STATIC_DIR hosts the console) (--url, else env HUBD_PUBLIC_URL, e.g. https://my-hub.example.ts.net/hub; no QR when neither is set). --label names the device in "tokens list"
  hubd helper code --host-id <id> --data-dir <dir>             print a one-time enrolment code for the locked helper of that computer (valid 10 minutes) and the hub's fingerprint
  hubd helper fingerprint|list --data-dir <dir>               the hub's signing fingerprint; the enrolled helpers
  hubd helper public-key --data-dir <dir>                      print the hub's public signing key (PEM), for the installer of the locked helper
  hubd helper revoke <helper-id> --data-dir <dir>             refuse that helper from its next request; its computer keeps the keys until they are removed there
  hubd helper new-key --data-dir <dir>                        replace a lost or damaged signing key; every helper then has to be set up again
  hubd work-orphans --data-dir <dir> [--apply] [--force]      list (dry run, the default) or delete, via appended work.deleted events, work items that are in the ledger as a lone work.created but have no .md.
                                                              hubd must be STOPPED even for the dry run (it takes the work-writer lock). --apply aborts unless --force when all items qualify, when a hub of <=10 items has >3, or above 10 items when more than max(3, 10%) qualify. A single genuine orphan on a 1-item hub needs --force (orphans >= total).
  hubd work-compact --data-dir <dir> [--dry-run]   (hub stopped: rewrite old work.noted lines as Record lines and drop the note, bound and unbound lines; idempotent, ledger backed up first)
  hubd kb-retire --data-dir <dir> --id <entryId> ... [--dry-run] [--force] [--port 3142] [--host 127.0.0.1]
                                                              retire KB entries and remove the sections that empties, with hubd running or stopped. Stopped: takes the KB writer lock and writes (entry_retired + section_removed). Running: goes through the hub's own operator routes (its lock and queue; kb.changed is emitted). --dry-run lists what would go and writes nothing. Anchored entries are refused unless --force. An unknown id is an error and nothing is written.
  hubd rebuild preview|apply|restore|list ... --data-dir <dir> [--port 3142] [--host 127.0.0.1]
                                                              KB section rebuild through the RUNNING hub (no stop needed): preview writes a plan file, apply commits exactly that plan under the hub's KB lock, restore undoes an apply. See the RUNBOOK for the flags.
  hubd tokens list --data-dir <dir>                           list device tokens (never the secrets)
  hubd tokens owner <id> [--unset] --data-dir <dir>           mark a console/browser token as the hub owner (may revoke any device); --unset clears it (allowed even for the last owner, from the host CLI). 'hubd pair --owner' mints one directly. Host CLI only
  hubd tokens owner --token-file <file> --data-dir <dir>      make the token whose secret is in <file> (JSON {"token":...}) an owner; found by hash, never by label. Prints promoted or already
  hubd tokens revoke <id> --data-dir <dir>                    revoke a token; a running hubd honours it at once and closes its event streams
env: HUBD_IDEMPOTENCY_KEEP_DAYS (how long Idempotency-Keys are remembered; default 7)
     HUBD_REFUSE_LEGACY_TOKENS=1 (refuse host-scoped worker tokens with a re-pair message; default off)
     HUBD_MIN_CLIENT_VERSION (semver floor for X-Wolfpack-Client; older = 426; default none)
     HUBD_CURATOR=0 turns the hub KB sweep off (default on; a hub with custom HUBD_INBOX_ROOT/HUBD_RECEIPTS_ROOT stays off unless set to 1) / HUBD_CURATOR_POLL_MS (default 60000) / HUBD_CURATOR_MODELS (models.json path) / HUBD_PLUGINS (comma list of plug-in folders to load for the curator's models) / HUBD_EMBED_URL / HUBD_EMBED_MODEL
     HUBD_STATIC_DIR (serve the console's static export at / with no token; unset = nothing hosted)
     HUBD_SOCKET / HUBD_SOCKET_MODE (serve over a unix socket instead of TCP; not together with --port/--host)
     HUBD_INBOX_ROOT / HUBD_RECEIPTS_ROOT (librarian inbox + receipts roots, e.g. /home/wolf/librarian/inbox; default <data-dir>/kb/ops/contributions and /receipts)
--host other than loopback needs "dev --allow-network" (dev serves production data copies)`;

async function runHelper({ helper, dataDir, hostId }: CliArgs, log: (line: string) => void): Promise<void> {
  const store = createHelperStore(dataDir!);
  const stillHeld = (id: string) => {
    for (const h of store.read(id)?.held ?? [])
      log(`  the computer may still hold the key of ${h.service} (${h.user}); there: /usr/local/lib/wolfpack-helper/confirm disconnect ${h.user} ${h.service}`);
  };
  if (helper!.sub === "list") {
    const rows = store.all();
    const unreadable = store.unreadableIds();
    if (!rows.length && !unreadable.length) log("no helpers");
    for (const id of unreadable) log(`${id}  the record cannot be read${store.notInForce(id) ? "  not in force" : ""}`);
    for (const r of rows) {
      const out = store.notInForce(r.helperId);
      log(
        `${r.helperId}  host=${r.hostId}  key=${await helperFingerprint(r.publicKey)}  version=${r.version}${out ? "  not in force" : r.unheard ? "  waiting for its first call" : ""}`,
      );
      if (out) stillHeld(r.helperId);
      else for (const h of r.held) if (h.gone) log(`  not yet disconnected: ${h.service} (${h.user}, agent ${h.wolf ?? "unknown"})`);
    }
  } else if (helper!.sub === "revoke") {
    assertDataOwner(dataDir!);
    if (!store.revoke(helper!.id!)) throw new Error("no such helper");
    log(`revoked ${helper!.id}`);
    stillHeld(helper!.id!);
  } else if (helper!.sub === "new-key") {
    log(`new signing key, hub fingerprint: ${newHelperKey(dataDir!).fingerprint}\nset every helper up again`);
  } else if (helper!.sub === "fingerprint" || helper!.sub === "public-key") {
    const key = readHelperKey(dataDir!);
    if (!key)
      throw new Error(
        "this hub has no usable helper signing key; `hubd helper code` makes the first one, `hubd helper new-key` replaces a lost or damaged one",
      );
    log(helper!.sub === "fingerprint" ? key.fingerprint : key.publicKeyPem.trimEnd());
  } else {
    const { fingerprint } = loadOrCreateHelperKey(dataDir!);
    const { code, expiresAt } = store.mintCode(hostId!);
    log(`enrolment code: ${code}\nfor the helper of host ${hostId}; single-use, expires ${new Date(expiresAt).toISOString()}\nhub fingerprint: ${fingerprint}`);
    for (const r of store.active().filter((x) => x.hostId === hostId))
      log(`warning: using this code replaces the helper ${r.helperId}; keys it holds stay on the computer until removed there`);
  }
}

export function parseArgs(argv: string[]): CliArgs {
  const [command, ...rest0] = argv;
  if (command === "helper") {
    const [sub, ...rest] = rest0;
    if (sub !== "code" && sub !== "fingerprint" && sub !== "public-key" && sub !== "list" && sub !== "revoke" && sub !== "new-key")
      throw new Error(`helper needs code, fingerprint, public-key, list, revoke or new-key\n${USAGE}`);
    const id = sub === "revoke" ? rest.shift() : undefined;
    const flags = new Map<string, string>();
    for (let i = 0; i < rest.length; i += 2) {
      const [flag, value] = [rest[i]!, rest[i + 1]];
      if ((flag !== "--data-dir" && !(flag === "--host-id" && sub === "code")) || value === undefined)
        throw new Error(`helper ${sub} does not take ${flag}\n${USAGE}`);
      flags.set(flag, value);
    }
    const dataDir = flags.get("--data-dir");
    const hostId = flags.get("--host-id");
    if (!dataDir) throw new Error("helper requires --data-dir");
    if (sub === "code" && !hostId) throw new Error("helper code requires --host-id");
    if (sub === "revoke" && (!id || id.startsWith("--"))) throw new Error("helper revoke needs a helper id");
    return {
      command,
      port: 0,
      host: "127.0.0.1",
      allowNetwork: false,
      seedWolves: [],
      dataDir,
      ...(hostId ? { hostId } : {}),
      helper: { sub, ...(id ? { id } : {}) },
    };
  }
  if (command === "work-server") return { command, port: 0, host: "127.0.0.1", allowNetwork: false, seedWolves: [], workServerArgv: rest0 };
  if (command === "rebuild")
    return { command, port: hubdPort(process.env, 3142), host: "127.0.0.1", allowNetwork: false, seedWolves: [], rebuild: parseRebuildArgs(rest0) };
  if (
    command !== "serve" &&
    command !== "dev" &&
    command !== "export" &&
    command !== "import" &&
    command !== "pair" &&
    command !== "tokens" &&
    command !== "work-orphans" &&
    command !== "kb-retire" &&
    command !== "work-compact"
  )
    throw new Error(command ? `unknown command ${command}\n${USAGE}` : USAGE);
  let rest = rest0;
  let sub: CliArgs["sub"];
  let tokenId: string | undefined;
  if (command === "tokens") {
    if (rest[0] !== "list" && rest[0] !== "revoke" && rest[0] !== "owner") throw new Error(`tokens needs list, revoke or owner\n${USAGE}`);
    sub = rest[0];
    rest = rest.slice(1);
    if (sub === "owner" && rest[0] === "--token-file") {
      // by secret: no id; the file path is the flag's value, parsed below
    } else if (sub === "revoke" || sub === "owner") {
      if (!rest[0] || rest[0].startsWith("--")) throw new Error(`tokens ${sub} needs a token id`);
      tokenId = rest[0];
      rest = rest.slice(1);
    }
  }
  const out: CliArgs = {
    command,
    port: hubdPort(),
    host: "127.0.0.1",
    allowNetwork: false,
    seedWolves: [],
    ...(sub ? { sub } : {}),
    ...(tokenId ? { tokenId } : {}),
  };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i]!;
    const val0 = () => {
      const v = rest[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
      return v;
    };
    if (command === "work-compact" && flag === "--dry-run") {
      out.dryRun = true;
      continue;
    }
    if (command === "kb-retire") {
      if (flag === "--dry-run") {
        out.dryRun = true;
        continue;
      }
      if (flag === "--id") {
        (out.retireIds ??= []).push(val0());
        continue;
      }
      if (flag === "--force") {
        out.force = true;
        continue;
      }
    }
    if (command === "work-orphans" && flag === "--apply") {
      out.apply = true;
      continue;
    }
    if (command === "work-orphans" && flag === "--force") {
      out.force = true;
      continue;
    }
    if (command === "pair" && flag === "--owner") {
      out.owner = true;
      continue;
    }
    if (command === "pair" && flag === "--signed") {
      out.signed = true;
      continue;
    }
    if (command === "tokens" && out.sub === "owner" && flag === "--unset") {
      out.unset = true;
      continue;
    }
    if (command === "tokens" && out.sub === "owner" && flag === "--token-file") {
      out.tokenFile = val0();
      continue;
    }
    if (command === "pair" && flag === "--label") {
      out.label = val0().slice(0, 64);
      continue;
    }
    if (command === "pair" && flag === "--url") {
      out.url = val0();
      continue;
    }
    if (command === "pair" && (flag === "--kind" || flag === "--host-id")) {
      const v = val0();
      if (flag === "--kind") {
        if (v !== "worker" && v !== "console" && v !== "browser") throw new Error("--kind must be worker, console or browser");
        out.kind = v;
      } else out.hostId = v;
      continue;
    }
    if ((command === "pair" || command === "tokens") && flag !== "--data-dir") throw new Error(`${command} does not take ${flag}\n${USAGE}`);
    if ((command === "export" || command === "import") && !["--data-dir", command === "export" ? "--out" : "--in"].includes(flag))
      throw new Error(`${command} does not take ${flag}\n${USAGE}`);
    const val = () => {
      const v = rest[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
      return v;
    };
    if (flag === "--data-dir") out.dataDir = val();
    else if (flag === "--seed-domains") out.seedDomains = val();
    else if (flag === "--seed-wolf") out.seedWolves.push(val());
    else if (flag === "--out" && command === "export") out.out = val();
    else if (flag === "--in" && command === "import") out.in = val();
    else if (flag === "--console-url" && (command === "serve" || command === "dev")) out.consoleUrl = normalizeConsoleUrl(val());
    else if (flag === "--socket" && command === "serve") out.socket = val();
    else if (flag === "--socket-mode" && command === "serve") out.socketMode = parseSocketMode(val());
    else if (flag === "--host") {
      out.host = val();
      out.tcpExplicit = true;
    } else if (flag === "--snapshot" && command === "dev") out.snapshot = val();
    else if (flag === "--allow-network" && command === "dev") out.allowNetwork = true;
    else if (flag === "--port") {
      const raw = val();
      const p = /^\d+$/.test(raw) ? Number(raw) : NaN;
      if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error("--port must be an integer from 1 to 65535");
      out.port = p;
      out.tcpExplicit = true;
    } else throw new Error(`unknown argument ${flag}\n${USAGE}`);
  }
  if (command === "export" && (!out.dataDir || !out.out)) throw new Error("export requires --data-dir and --out");
  if (command === "import" && (!out.dataDir || !out.in)) throw new Error("import requires --data-dir and --in");
  if (command === "pair") {
    if (!out.kind) throw new Error("pair requires --kind worker|console|browser");
    if (out.kind === "worker" && !out.hostId) throw new Error("pair --kind worker requires --host-id <id>");
    if (out.kind !== "worker" && out.hostId) throw new Error("--host-id is only for --kind worker");
    if (out.kind === "worker" && out.owner) throw new Error("--owner is not for --kind worker");
  }
  if ((command === "pair" || command === "tokens" || command === "work-orphans" || command === "kb-retire" || command === "work-compact") && !out.dataDir)
    throw new Error(`${command} requires --data-dir`);
  if (command === "kb-retire" && !out.retireIds?.length) throw new Error("kb-retire needs at least one --id");
  if (command === "tokens" && out.tokenFile && out.tokenId) throw new Error("tokens owner takes a token id or --token-file, not both");
  if (command === "serve" && !out.dataDir) throw new Error("serve requires --data-dir");
  if (out.socket !== undefined) {
    if (out.tcpExplicit) throw new Error("--socket cannot be combined with --port/--host: pick TCP or a unix socket");
    assertSocketPath(out.socket);
  }
  if (out.socketMode !== undefined && out.socket === undefined) throw new Error("--socket-mode needs --socket");
  if (command === "dev" && !out.snapshot && !out.dataDir) throw new Error("dev requires --snapshot <host> or --data-dir <existing snapshot>");
  if (command === "dev" && !isLoopback(out.host) && !out.allowNetwork)
    throw new Error(`refusing to bind dev mode (production data copy) to non-loopback host ${out.host} without --allow-network`);
  return out;
}

export async function runAsProcess(argv: string[], env = process.env, log: (m: string) => void = console.log) {
  const { command } = parseArgs(argv);
  const guard = command === "serve" || command === "dev" ? installCrashGuard(process, "hubd") : undefined;
  const hub = await main(argv, env, log);
  guard?.markStarted();
  return hub;
}

export async function main(argv: string[], env = process.env, log: (m: string) => void = console.log) {
  const args = parseArgs(argv);
  if (args.command === "work-server") return (await import("./work-server.js")).workServerMain(args.workServerArgv!);
  if (args.command === "rebuild") return runRebuildCli(args.rebuild!, log);
  if (args.command === "export") {
    const { manifest, skipped } = exportHub({ dataDir: args.dataDir!, out: args.out! });
    log(
      `hubd export: ${args.out} (${manifest.files.length} files, work events ${manifest.lastEventSequence}, kb ledger lines ${manifest.kbLedgerLines})${skipped.length ? `; not exported: ${skipped.join(", ")}` : ""}`,
    );
    return;
  }
  if (args.command === "import") {
    const manifest = importHub({ dataDir: args.dataDir!, in: args.in! });
    log(`hubd import: ${args.dataDir} (${manifest.files.length} files verified, work events ${manifest.lastEventSequence})`);
    return;
  }
  if (args.command === "pair") {
    const label = args.label ?? (args.kind === "browser" ? `Browser ${new Date().toISOString().slice(0, 10)}` : undefined);
    const { code, expiresAt } = createTokenStore(args.dataDir!).mintPairingCode({
      kind: args.kind!,
      ...(args.hostId ? { hostId: args.hostId } : {}),
      ...(label ? { label } : {}),
      ...(args.owner ? { isOwner: true } : {}),
      ...(args.signed ? { signed: true } : {}),
    });
    log(
      `pairing code: ${code}\nfor a ${args.kind}${args.hostId ? ` token for host ${args.hostId}` : " token"}; single-use, expires ${expiresAt} (${PAIRING_TTL_MS / 60000} minutes)`,
    );
    if (args.kind === "browser") {
      const base = (args.url ?? env.HUBD_PUBLIC_URL)?.trim().replace(/\/+$/, "");
      if (!base) log("no QR code: pass --url <hub base url> (or set HUBD_PUBLIC_URL) to print one");
      else {
        // The hosted static console routes by hash; its pair page prefills from the hash query. Without it, hubd's own pair page.
        const link = env.HUBD_STATIC_DIR?.trim() ? `${base}/#/pair?code=${encodeURIComponent(code)}` : `${base}/pair?code=${encodeURIComponent(code)}`;
        const { default: qr } = await import("qrcode-terminal"); // lazy: only the browser-pair path needs it
        const art = await new Promise<string>((r) => qr.generate(link, { small: true }, r));
        log(`${art}\n${link}`);
      }
    }
    return;
  }
  if (args.command === "helper") return runHelper(args, log);
  if (args.command === "work-compact") {
    const compacted = workCompact({ dataDir: args.dataDir!, dryRun: !!args.dryRun });
    for (const l of formatWorkCompact(compacted, !!args.dryRun)) log(l);
    if (compacted.kept.length) {
      // Notes that did not fit stay in the ledger: say so loudly and fail, so a script does not treat the migration as complete.
      log(
        `warning: ${compacted.kept.length} item(s) kept notes in the ledger because their Record is full; compact or archive them and run work-compact again`,
      );
      process.exitCode = 1;
    }
    return;
  }
  if (args.command === "kb-retire") {
    try {
      for (const l of formatKbRetireReport(
        await kbRetire({ dataDir: args.dataDir!, ids: args.retireIds!, dryRun: !!args.dryRun, force: !!args.force, port: args.port, host: args.host }),
      ))
        log(l);
    } catch (e) {
      // the hub already retired the entries: say what, then fail
      if (e instanceof KbRetirePartialError) for (const l of formatKbRetireReport(e.report)) log(l);
      throw e;
    }
    return;
  }
  if (args.command === "work-orphans") {
    const r = cleanOrphans(args.dataDir!, { apply: !!args.apply, force: !!args.force });
    log(`${r.orphans.length} orphan(s) of ${r.total} items (limit without --force: ${r.limit}):`);
    for (const o of r.orphans) log(`orphan ${o.id}  ${o.domain}  ${o.title}`);
    for (const w of r.warnings) log(`warning: ${w}`);
    for (const k of r.skipped) log(`skipped ${k.id}: ${k.reason.replace(/[\u0000-\u001f\u007f]/g, " ")}`);
    if (r.aborted) throw new Error(r.aborted);
    log(
      args.apply
        ? `hubd work-orphans: deleted ${r.deleted.length} item(s)`
        : overLimit(r.orphans.length, r.total)
          ? "hubd work-orphans: dry run; --apply would abort without --force"
          : "hubd work-orphans: dry run (pass --apply to delete)",
    );
    return;
  }
  if (args.command === "tokens") {
    const store = createTokenStore(args.dataDir!);
    if (args.sub === "revoke") {
      if (!store.revoke(args.tokenId!)) throw new Error(`no token ${args.tokenId}`);
      log(`revoked ${args.tokenId}`);
      return;
    }
    if (args.sub === "owner" && args.tokenFile) {
      if (args.unset) throw new Error("tokens owner --token-file only promotes; use the token id with --unset");
      let secret: unknown;
      try {
        secret = JSON.parse(readFileSync(args.tokenFile, "utf8")).token;
      } catch {
        throw new Error(`cannot read a token from ${args.tokenFile}`);
      }
      if (typeof secret !== "string" || !secret) throw new Error(`${args.tokenFile} has no token`);
      log(`token in ${args.tokenFile}: ${store.setOwnerBySecret(secret)}`);
      return;
    }
    if (args.sub === "owner") {
      if (!args.tokenId) throw new Error("tokens owner needs a token id or --token-file");
      store.setOwner(args.tokenId!, !args.unset);
      log(`${args.tokenId} ${args.unset ? "is no longer an owner" : "is now an owner"}`);
      return;
    }
    const rows = store.list();
    if (rows.length === 0) log("no tokens");
    for (const t of rows)
      log(
        `${t.id}  ${t.kind.padEnd(7)} ${t.label}${t.isOwner ? "  isOwner=true" : ""}  owner=${t.owner}  created=${t.createdAt}  lastUsed=${t.lastUsedAt ?? "never"}`,
      );
    return;
  }
  if (env.HUBD_API_KEY) throw new Error("HUBD_API_KEY is no longer supported; remove it and pair devices with `hubd pair`");
  if (args.command === "dev" && !isLoopback(args.host))
    log(
      `!!! WARNING: dev mode is binding to ${args.host} (--allow-network). This serves a COPY OF PRODUCTION DATA to the network, protected only by device tokens. !!!`,
    );
  let dataDir: string;
  if (args.command === "dev") {
    dataDir = assertSafeDevDataDir(args.dataDir ?? defaultDevDataDir());
    if (args.snapshot) {
      log(`hubd dev: pulling read-only snapshot of ${args.snapshot} into ${dataDir}`);
      const m = await takeSnapshot({ host: args.snapshot, dataDir });
      log(`hubd dev: snapshot ok (${m.fileCount} files, ledger sha256 ${m.ledgerSha256.slice(0, 12)})`);
    } else {
      const state = snapshotState(dataDir);
      if (state === "none") throw new Error(`${dataDir} has no DEV-SNAPSHOT marker; refusing to treat it as a dev snapshot`);
      if (state === "incomplete")
        throw new Error(
          `${dataDir} is an INCOMPLETE snapshot (a pull did not finish); re-run \`hubd dev --snapshot <host> --data-dir ${dataDir}\` to retry, or use a fresh dir`,
        );
    }
  } else dataDir = assertNotLiveMirror(args.dataDir!); // serve: no live mirror/den; /var/wolfpack is allowed (VPS hub)
  if (env.HUBD_CONSOLE_URL?.trim() || args.consoleUrl) {
    const cu = new URL(args.consoleUrl ?? env.HUBD_CONSOLE_URL!.trim());
    if (cu.protocol === "http:" && !isLoopback(cu.hostname))
      log(`warning: the console URL ${cu.origin} is plain http on a non-loopback host; paired tokens travel to it in the clear. Use https (tailscale serve).`);
  }
  const socket = args.socket ?? (env.HUBD_SOCKET?.trim() || undefined);
  if (socket !== undefined && args.command !== "serve") throw new Error("a unix socket is only supported by serve");
  if (socket !== undefined && args.tcpExplicit) throw new Error("HUBD_SOCKET cannot be combined with --port/--host: pick TCP or a unix socket");
  const socketMode = args.socketMode ?? (env.HUBD_SOCKET_MODE?.trim() ? parseSocketMode(env.HUBD_SOCKET_MODE) : undefined);
  if (socketMode !== undefined && socket === undefined) throw new Error("HUBD_SOCKET_MODE / --socket-mode needs a unix socket (HUBD_SOCKET or --socket)");
  if (socket !== undefined) assertSocketPath(socket);
  const listen = socket !== undefined ? { socketPath: socket, ...(socketMode !== undefined ? { socketMode } : {}) } : { port: args.port, host: args.host };
  const curator = args.command === "dev" && !env.HUBD_CURATOR?.trim() ? { enabled: false } : curatorFromEnv(env); // dev: a snapshot never sweeps unless asked (and asking is refused below)
  const windowMax = curatorWindowMax(env); // parsed before the port is bound: a bad value must fail the start
  if (curator.enabled && args.command === "dev") throw new Error("HUBD_CURATOR is not allowed in dev mode (a snapshot must never run the sweep)");
  if (curator.plugins?.length) log(`plugins: loaded ${(await loadCuratorPlugins(curator, env)).join(", ")}`);
  const hub = await createHubServer({
    dataDir,
    ...listen,
    curator,
    consoleUrl: args.consoleUrl ?? (env.HUBD_CONSOLE_URL?.trim() ? normalizeConsoleUrl(env.HUBD_CONSOLE_URL) : undefined),
    inboxRoot: env.HUBD_INBOX_ROOT?.trim() || undefined,
    receiptsRoot: env.HUBD_RECEIPTS_ROOT?.trim() || undefined,
    idempotencyKeepMs: idempotencyKeepMs(env),
    refuseLegacyTokens: /^(1|true|yes|on)$/i.test(env.HUBD_REFUSE_LEGACY_TOKENS?.trim() ?? ""),
    minClientVersion: env.HUBD_MIN_CLIENT_VERSION?.trim() || undefined,
    staticDir: env.HUBD_STATIC_DIR?.trim() || undefined,
    usageDir: env.HUBD_USAGE_DIR?.trim() || undefined,
    localLedgerDir: env.HUBD_LOCAL_LEDGER_DIR?.trim() || undefined,
    localMachine: env.HUBD_LOCAL_MACHINE?.trim() || undefined,
    registrySeed: { domainsYaml: args.seedDomains, wolfYamls: args.seedWolves },
  });
  if (args.command === "dev") log("hubd dev: DEV MODE. Writes are local-only to this snapshot and are NEVER pushed back to the source host.");
  let notifier: ReturnType<typeof startSdNotify> | undefined;
  let closing = false;
  const stop = () => {
    if (closing) return;
    closing = true;
    notifier?.stop();
    void hub.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  // Opt-in (the desktop app sets it, with HUBD_CURATOR_POLL_MS=0): SIGUSR2 runs one bounded curation window. Unset: no handler, hubd as before.
  // SIGUSR2 is POSIX-only (macOS, Linux). A loopback route could replace the signal later.
  // A SIGUSR2 with no handler kills the process, so the handler must exist whenever the sender may signal: the desktop
  // supervisor's `curatorOn` (model.onnx present) and this registration (windowMax > 0 && curator.enabled) use the same inputs.
  if (windowMax > 0 && curator.enabled !== false)
    process.on(
      "SIGUSR2",
      makeWindowHandler(() => hub.runCuratorOnce(), windowMax, log),
    );
  log(`hubd listening on ${hub.url} (data dir ${dataDir})`);
  notifier = startSdNotify({ env }); // systemd READY=1 + watchdog pings (work-wolfpack-94pN3co); no-op without NOTIFY_SOCKET
  return hub;
}

/** The SIGUSR2 handler: one window at a time; a signal while one runs logs "skipped: busy" and does nothing else. */
export function makeWindowHandler(runOnce: () => Promise<WindowTick>, max: number, log: (m: string) => void): () => void {
  let inWindow = false;
  return () => {
    if (inWindow) {
      log("curator window skipped: busy");
      return;
    }
    inWindow = true;
    void runCuratorWindow(runOnce, max, log).finally(() => {
      inWindow = false;
    });
  };
}

/** HUBD_IDEMPOTENCY_KEEP_DAYS: how long Idempotency-Keys are remembered, in days (a number > 0; unset = 7). */
export function idempotencyKeepMs(env: NodeJS.ProcessEnv): number | undefined {
  const raw = env.HUBD_IDEMPOTENCY_KEEP_DAYS?.trim();
  if (!raw) return undefined;
  const days = Number(raw);
  if (!Number.isFinite(days) || days <= 0) throw new Error(`HUBD_IDEMPOTENCY_KEEP_DAYS must be a number of days > 0 (got ${JSON.stringify(raw)})`);
  return days * 24 * 60 * 60 * 1000;
}

/** HUBD_CURATOR_WINDOW_MAX: the most curator ticks (one contribution each) one SIGUSR2 window runs. 0 / unset = no signal handler. */
export function curatorWindowMax(env: NodeJS.ProcessEnv): number {
  const raw = env.HUBD_CURATOR_WINDOW_MAX?.trim();
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`HUBD_CURATOR_WINDOW_MAX must be a whole number >= 0 (got ${JSON.stringify(raw)})`);
  return n;
}

type WindowTick = { outcome: string; processed: number; remaining: number } | undefined;

/** Up to `max` ticks, stopping early when the lane is empty or a tick cannot run. Logs one `curator window done` line the supervisor waits for. */
export async function runCuratorWindow(tick: () => Promise<WindowTick>, max: number, log: (m: string) => void): Promise<void> {
  let processed = 0;
  let remaining = 0;
  let why = "limit";
  try {
    for (let i = 0; i < max; i++) {
      const r = await tick();
      if (!r) {
        why = "off";
        break;
      }
      processed += r.processed;
      remaining = r.remaining;
      if (r.outcome !== "ran") {
        why = r.outcome;
        break;
      }
      if (r.remaining === 0) {
        why = "empty";
        break;
      }
    }
  } catch (e) {
    why = `error: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`;
  }
  log(`curator window done: processed=${processed} remaining=${remaining} stop=${why}`);
}

/**
 * The hub curator's options from env (see curator.ts): HUBD_CURATOR (unset = ON since F8; 0/false/off/no = off), HUBD_PLUGINS (comma list of plug-in folders loaded before the model table), HUBD_CURATOR_POLL_MS (default 60000,
 * 0 = no timer), HUBD_CURATOR_MODELS (path of a models.json), HUBD_EMBED_URL / HUBD_EMBED_MODEL (the embedding service, passed as options; the
 * process environment is never changed).
 */
export function curatorFromEnv(env: NodeJS.ProcessEnv): CuratorOptions {
  const raw = env.HUBD_CURATOR?.trim() ?? "";
  // Unset leaves `enabled` undefined: the hub then defaults to ON, except on a library hub (custom lanes) or while a wolf sweep lease is fresh.
  const enabled: boolean | undefined = raw === "" ? undefined : /^(1|true|on|yes)$/i.test(raw) ? true : false;
  if (enabled === false) return { enabled: false };
  const pollRaw = env.HUBD_CURATOR_POLL_MS?.trim();
  const pollMs = pollRaw ? Number(pollRaw) : DEFAULT_CURATOR_POLL_MS;
  if (!Number.isFinite(pollMs) || pollMs < 0) throw new Error(`HUBD_CURATOR_POLL_MS must be a number of milliseconds >= 0 (got ${JSON.stringify(pollRaw)})`);
  return {
    ...(enabled === undefined ? {} : { enabled }),
    pollMs,
    ...(env.HUBD_PLUGINS?.trim()
      ? {
          plugins: env.HUBD_PLUGINS.split(",")
            .map((x) => x.trim())
            .filter(Boolean),
        }
      : {}),
    ...(env.HUBD_CURATOR_MODELS?.trim() ? { modelsFile: env.HUBD_CURATOR_MODELS.trim() } : {}),
    ...(env.HUBD_EMBED_URL?.trim() ? { embedUrl: env.HUBD_EMBED_URL.trim() } : {}),
    ...(env.HUBD_EMBED_MODEL?.trim() ? { embedModel: env.HUBD_EMBED_MODEL.trim() } : {}),
    autoRebuildPreview: /^(1|true|on|yes)$/i.test(env.WOLFPACK_KB_AUTO_REBUILD_PREVIEW?.trim() ?? ""),
    replaceDryRun: !/^(1|true|on|yes)$/i.test(env.WOLFPACK_KB_REPLACE_MISFITS?.trim() ?? ""),
  };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  runAsProcess(process.argv.slice(2)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
