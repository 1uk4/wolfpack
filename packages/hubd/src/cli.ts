#!/usr/bin/env node
/** hubd CLI: `hubd serve` and `hubd dev`. Clients authenticate with device tokens (`hubd pair`); the old HUBD_API_KEY is no longer supported (serve/dev refuse to start while it is set). */
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createTokenStore, PAIRING_TTL_MS } from "./auth.js";
import { cleanOrphans, overLimit } from "./work-orphans.js";
import { formatReport, importWork } from "./work-import.js";
import { formatBackfillReport, kbBackfill } from "./kb-backfill.js";
import { formatAliasBackfillReport, kbBackfillAliases } from "./kb-backfill-aliases.js";
import { formatWorkMigrateArchived, workMigrateArchived } from "./work-migrate-archived.js";
import { formatWorkCompact, workCompact } from "./work-compact.js";
import { formatKbMigrateRetired, kbMigrateRetired } from "./kb-migrate-retired.js";
import { formatKbRetireReport, kbRetire, KbRetirePartialError } from "./kb-retire.js";
import { exportHub, importHub } from "./export.js";
import { normalizeConsoleUrl } from "./pair-page.js";
import { hubdPort } from "@wolfpack/protocol/runtime-home";
import { createHubServer } from "./server.js";
import { cutoverMain } from "./cutover/cli.js";
import { parseRebuildArgs, runRebuildCli, type RebuildCliArgs } from "./rebuild-cli.js";
import { DEFAULT_CURATOR_POLL_MS, type CuratorOptions } from "./curator.js";
import { assertSocketPath, parseSocketMode } from "./socket.js";
import { startSdNotify } from "./sd-notify.js";
import { assertNotLiveMirror, assertSafeDevDataDir, defaultDevDataDir, snapshotState, takeSnapshot } from "./snapshot.js";

export interface CliArgs {
  command: "serve" | "dev" | "export" | "import" | "pair" | "tokens" | "work-orphans" | "work-import" | "kb-backfill" | "kb-retire" | "kb-migrate-retired" | "work-migrate-archived" | "work-compact" | "rebuild" | "cutover" | "work-server";
  /** cutover: the verb and flags, parsed in cutover/cli.ts. */
  cutover?: string[];
  /** rebuild: the parsed sub-command (see rebuild-cli.ts). */
  rebuild?: RebuildCliArgs;
  fromDomains?: string;
  fromLedger?: string;
  /** kb-backfill */
  receipts?: string;
  inbox?: string;
  librarianLedger?: string;
  /** kb-backfill: copy only the librarian's aliased + entry_retired events (works on a ledger with curator events, no --force). */
  aliases?: boolean;
  /** kb-retire: entry ids to retire. */
  retireIds?: string[];
  tz?: string;
  dryRun?: boolean;
  domainList?: string[];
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
  hubd work-orphans --data-dir <dir> [--apply] [--force]      list (dry run, the default) or delete, via appended work.deleted events, work items that are in the ledger as a lone work.created but have no .md.
                                                              hubd must be STOPPED even for the dry run (it takes the work-writer lock). --apply aborts unless --force when all items qualify, when a hub of <=10 items has >3, or above 10 items when more than max(3, 10%) qualify. A single genuine orphan on a 1-item hub needs --force (orphans >= total).
  hubd work-import --from-domains <dir> --from-ledger <file> --data-dir <dir> [--dry-run] [--domains personal,wolfpack]
                                                              merge the legacy work store (its domains dir and ledger, read-only) into this hub: migration duplicates collapsed, missing ledger events added (each source keeps its order, merged by time), legacy-only .md copied, newer-wins for items in both, file-only items seeded into the ledger. Backs up under <dir>/backups first. hubd must be STOPPED (work-writer lock); safe to re-run.
  hubd kb-backfill --aliases --librarian-ledger <file> --data-dir <dir> [--dry-run] [--tz <IANA>]
                                                              copy the librarian's aliased + entry_retired events (bf- ids, idempotent) so the curator routes known den topics by alias. Skips keys the hub curator already aliased. hubd must be STOPPED (takes the KB writer lock). Safe on a ledger with curator events (no --force). Dry run lists skipped keys and unresolved targets.
  hubd kb-backfill --receipts <dir> --inbox <dir> --librarian-ledger <file> --data-dir <dir> [--tz <IANA, default UTC>] [--dry-run] [--force]
                                                              one-off, idempotent: append the librarian's past curation decisions (receipts + _processed, kb-repair via the librarian ledger's aliased events) to the hub KB ledger so /kb-activity shows history. Run as the hubd user (file ownership); stop hubd or rely on the KB writer lock. Events carry ids starting "bf-".
  hubd work-compact --data-dir <dir> [--dry-run]   (hub stopped: rewrite old work.noted lines as Record lines and drop the note, bound and unbound lines; idempotent, ledger backed up first)
  hubd work-migrate-archived --data-dir <dir> [--dry-run]   (hub stopped: turn the legacy archived stage into the archived flag; idempotent, ledger backed up first)
  hubd kb-migrate-retired --data-dir <dir> [--dry-run]   (hub stopped: index entries retired before retired/ existed)
  hubd kb-retire --data-dir <dir> --id <entryId> ... [--dry-run] [--force] [--port 3142] [--host 127.0.0.1]
                                                              retire KB entries and remove the sections that empties, with hubd running or stopped. Stopped: takes the KB writer lock and writes (entry_retired + section_removed). Running: goes through the hub's own operator routes (its lock and queue; kb.changed is emitted). --dry-run lists what would go and writes nothing. Anchored entries are refused unless --force. An unknown id is an error and nothing is written.
  hubd cutover snapshot|plan|apply|verify --hub-data <dir> --backup-dir <dir>   migrate a legacy hub into the new layout; plan writes nothing, apply needs a verified backup and a stopped hub
  hubd rebuild preview|apply|restore|list ... --data-dir <dir> [--port 3142] [--host 127.0.0.1]
                                                              KB section rebuild through the RUNNING hub (no stop needed): preview writes a plan file, apply commits exactly that plan under the hub's KB lock, restore undoes an apply. See the RUNBOOK for the flags.
  hubd tokens list --data-dir <dir>                           list device tokens (never the secrets)
  hubd tokens owner <id> [--unset] --data-dir <dir>           mark a console/browser token as the hub owner (may revoke any device); --unset clears it (allowed even for the last owner, from the host CLI). 'hubd pair --owner' mints one directly. Host CLI only
  hubd tokens owner --token-file <file> --data-dir <dir>      make the token whose secret is in <file> (JSON {"token":...}) an owner; found by hash, never by label. Prints promoted or already
  hubd tokens revoke <id> --data-dir <dir>                    revoke a token; a running hubd honours it at once and closes its event streams
env: HUBD_IDEMPOTENCY_KEEP_DAYS (how long Idempotency-Keys are remembered; default 7)
     HUBD_REFUSE_LEGACY_TOKENS=1 (refuse host-scoped worker tokens with a re-pair message; default off)
     HUBD_MIN_CLIENT_VERSION (semver floor for X-Wolfpack-Client; older = 426; default none)
     HUBD_CURATOR=0 turns the hub KB sweep off (default on; a hub with custom HUBD_INBOX_ROOT/HUBD_RECEIPTS_ROOT stays off unless set to 1) / HUBD_CURATOR_POLL_MS (default 60000) / HUBD_CURATOR_MODELS (models.json path) / HUBD_EMBED_URL / HUBD_EMBED_MODEL
     HUBD_STATIC_DIR (serve the console's static export at / with no token; unset = nothing hosted)
     HUBD_SOCKET / HUBD_SOCKET_MODE (serve over a unix socket instead of TCP; not together with --port/--host)
     HUBD_INBOX_ROOT / HUBD_RECEIPTS_ROOT (librarian inbox + receipts roots, e.g. /home/wolf/librarian/inbox; default <data-dir>/kb/ops/contributions and /receipts)
--host other than loopback needs "dev --allow-network" (dev serves production data copies)`;

export function parseArgs(argv: string[]): CliArgs {
  const [command, ...rest0] = argv;
  if (command === "work-server") return { command, port: 0, host: "127.0.0.1", allowNetwork: false, seedWolves: [], cutover: rest0 };
  if (command === "cutover") return { command, port: hubdPort(process.env, 3142), host: "127.0.0.1", allowNetwork: false, seedWolves: [], cutover: rest0 };
  if (command === "rebuild") return { command, port: hubdPort(process.env, 3142), host: "127.0.0.1", allowNetwork: false, seedWolves: [], rebuild: parseRebuildArgs(rest0) };
  if (command !== "serve" && command !== "dev" && command !== "export" && command !== "import" && command !== "pair" && command !== "tokens" && command !== "work-orphans" && command !== "work-import" && command !== "kb-backfill" && command !== "kb-retire" && command !== "kb-migrate-retired" && command !== "work-migrate-archived" && command !== "work-compact") throw new Error(USAGE);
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
  const out: CliArgs = { command, port: hubdPort(), host: "127.0.0.1", allowNetwork: false, seedWolves: [], ...(sub ? { sub } : {}), ...(tokenId ? { tokenId } : {}) };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i]!;
    const val0 = () => {
      const v = rest[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
      return v;
    };
    if (command === "work-import") {
      if (flag === "--dry-run") { out.dryRun = true; continue; }
      if (flag === "--from-domains") { out.fromDomains = val0(); continue; }
      if (flag === "--from-ledger") { out.fromLedger = val0(); continue; }
      if (flag === "--domains") { out.domainList = val0().split(",").map((x) => x.trim()).filter(Boolean); continue; }
    }
    if (command === "kb-backfill") {
      if (flag === "--dry-run") { out.dryRun = true; continue; }
      if (flag === "--receipts") { out.receipts = val0(); continue; }
      if (flag === "--inbox") { out.inbox = val0(); continue; }
      if (flag === "--librarian-ledger") { out.librarianLedger = val0(); continue; }
      if (flag === "--tz") { out.tz = val0(); continue; }
      if (flag === "--force") { out.force = true; continue; }
      if (flag === "--aliases") { out.aliases = true; continue; }
    }
    if ((command === "kb-migrate-retired" || command === "work-migrate-archived" || command === "work-compact") && flag === "--dry-run") { out.dryRun = true; continue; }
    if (command === "kb-retire") {
      if (flag === "--dry-run") { out.dryRun = true; continue; }
      if (flag === "--id") { (out.retireIds ??= []).push(val0()); continue; }
      if (flag === "--force") { out.force = true; continue; }
    }
    if (command === "work-orphans" && flag === "--apply") { out.apply = true; continue; }
    if (command === "work-orphans" && flag === "--force") { out.force = true; continue; }
    if (command === "pair" && flag === "--owner") { out.owner = true; continue; }
    if (command === "pair" && flag === "--signed") { out.signed = true; continue; }
    if (command === "tokens" && out.sub === "owner" && flag === "--unset") { out.unset = true; continue; }
    if (command === "tokens" && out.sub === "owner" && flag === "--token-file") { out.tokenFile = val0(); continue; }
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
    if ((command === "export" || command === "import") && !["--data-dir", command === "export" ? "--out" : "--in"].includes(flag)) throw new Error(`${command} does not take ${flag}\n${USAGE}`);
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
    }
    else if (flag === "--snapshot" && command === "dev") out.snapshot = val();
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
  if ((command === "pair" || command === "tokens" || command === "work-orphans" || command === "work-import" || command === "kb-backfill" || command === "kb-retire" || command === "kb-migrate-retired" || command === "work-migrate-archived" || command === "work-compact") && !out.dataDir) throw new Error(`${command} requires --data-dir`);
  if (command === "work-import" && (!out.fromDomains || !out.fromLedger)) throw new Error("work-import requires --from-domains and --from-ledger");
  if (command === "kb-retire" && !out.retireIds?.length) throw new Error("kb-retire needs at least one --id");
  if (command === "kb-backfill" && !out.aliases && (!out.receipts || !out.inbox)) throw new Error("kb-backfill requires --receipts and --inbox");
  if (command === "kb-backfill" && out.aliases && !out.librarianLedger) throw new Error("kb-backfill --aliases requires --librarian-ledger");
  if (command === "tokens" && out.tokenFile && out.tokenId) throw new Error("tokens owner takes a token id or --token-file, not both");
  if (command === "serve" && !out.dataDir) throw new Error("serve requires --data-dir");
  if (out.socket !== undefined) {
    if (out.tcpExplicit) throw new Error("--socket cannot be combined with --port/--host: pick TCP or a unix socket");
    assertSocketPath(out.socket);
  }
  if (out.socketMode !== undefined && out.socket === undefined) throw new Error("--socket-mode needs --socket");
  if (command === "dev" && !out.snapshot && !out.dataDir) throw new Error("dev requires --snapshot <host> or --data-dir <existing snapshot>");
  if (command === "dev" && !isLoopback(out.host) && !out.allowNetwork) throw new Error(`refusing to bind dev mode (production data copy) to non-loopback host ${out.host} without --allow-network`);
  return out;
}

export async function main(argv: string[], env = process.env, log: (m: string) => void = console.log) {
  const args = parseArgs(argv);
  if (args.command === "work-server") return (await import("./work-server.js")).workServerMain(args.cutover!);
  if (args.command === "cutover") return cutoverMain(args.cutover!, log);
  if (args.command === "rebuild") return runRebuildCli(args.rebuild!, log);
  if (args.command === "export") {
    const { manifest, skipped } = exportHub({ dataDir: args.dataDir!, out: args.out! });
    log(`hubd export: ${args.out} (${manifest.files.length} files, work events ${manifest.lastEventSequence}, kb ledger lines ${manifest.kbLedgerLines})${skipped.length ? `; not exported: ${skipped.join(", ")}` : ""}`);
    return;
  }
  if (args.command === "import") {
    const manifest = importHub({ dataDir: args.dataDir!, in: args.in! });
    log(`hubd import: ${args.dataDir} (${manifest.files.length} files verified, work events ${manifest.lastEventSequence})`);
    return;
  }
  if (args.command === "pair") {
    const label = args.label ?? (args.kind === "browser" ? `Browser ${new Date().toISOString().slice(0, 10)}` : undefined);
    const { code, expiresAt } = createTokenStore(args.dataDir!).mintPairingCode({ kind: args.kind!, ...(args.hostId ? { hostId: args.hostId } : {}), ...(label ? { label } : {}), ...(args.owner ? { isOwner: true } : {}), ...(args.signed ? { signed: true } : {}) });
    log(`pairing code: ${code}\nfor a ${args.kind}${args.hostId ? ` token for host ${args.hostId}` : " token"}; single-use, expires ${expiresAt} (${PAIRING_TTL_MS / 60000} minutes)`);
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
  if (args.command === "work-import") {
    for (const l of formatReport(importWork({ fromDomains: args.fromDomains!, fromLedger: args.fromLedger!, dataDir: args.dataDir!, dryRun: !!args.dryRun, ...(args.domainList ? { domains: args.domainList } : {}) }))) log(l);
    return;
  }
  if (args.command === "work-migrate-archived") {
    for (const l of formatWorkMigrateArchived(workMigrateArchived({ dataDir: args.dataDir!, dryRun: !!args.dryRun }), !!args.dryRun)) log(l);
    return;
  }
  if (args.command === "work-compact") {
    const compacted = workCompact({ dataDir: args.dataDir!, dryRun: !!args.dryRun });
    for (const l of formatWorkCompact(compacted, !!args.dryRun)) log(l);
    if (compacted.kept.length) {
      // Notes that did not fit stay in the ledger: say so loudly and fail, so a script does not treat the migration as complete.
      log(`warning: ${compacted.kept.length} item(s) kept notes in the ledger because their Record is full; compact or archive them and run work-compact again`);
      process.exitCode = 1;
    }
    return;
  }
  if (args.command === "kb-migrate-retired") {
    for (const l of formatKbMigrateRetired(kbMigrateRetired({ dataDir: args.dataDir!, dryRun: !!args.dryRun }), !!args.dryRun)) log(l);
    return;
  }
  if (args.command === "kb-retire") {
    try {
      for (const l of formatKbRetireReport(await kbRetire({ dataDir: args.dataDir!, ids: args.retireIds!, dryRun: !!args.dryRun, force: !!args.force, port: args.port, host: args.host }))) log(l);
    } catch (e) {
      // the hub already retired the entries: say what, then fail
      if (e instanceof KbRetirePartialError) for (const l of formatKbRetireReport(e.report)) log(l);
      throw e;
    }
    return;
  }
  if (args.command === "kb-backfill") {
    if (args.aliases) {
      for (const l of formatAliasBackfillReport(await kbBackfillAliases({ librarianLedger: args.librarianLedger!, dataDir: args.dataDir!, dryRun: !!args.dryRun, ...(args.tz ? { tz: args.tz } : {}) }))) log(l);
      return;
    }
    const r = await kbBackfill({ receipts: args.receipts!, inbox: args.inbox!, dataDir: args.dataDir!, dryRun: !!args.dryRun, force: !!args.force, ...(args.librarianLedger ? { librarianLedger: args.librarianLedger } : {}), ...(args.tz ? { tz: args.tz } : {}) });
    for (const l of formatBackfillReport(r)) log(l);
    return;
  }
  if (args.command === "work-orphans") {
    const r = cleanOrphans(args.dataDir!, { apply: !!args.apply, force: !!args.force });
    log(`${r.orphans.length} orphan(s) of ${r.total} items (limit without --force: ${r.limit}):`);
    for (const o of r.orphans) log(`orphan ${o.id}  ${o.domain}  ${o.title}`);
    for (const w of r.warnings) log(`warning: ${w}`);
    for (const k of r.skipped) log(`skipped ${k.id}: ${k.reason.replace(/[\u0000-\u001f\u007f]/g, " ")}`);
    if (r.aborted) throw new Error(r.aborted);
    log(args.apply ? `hubd work-orphans: deleted ${r.deleted.length} item(s)` : overLimit(r.orphans.length, r.total) ? "hubd work-orphans: dry run; --apply would abort without --force" : "hubd work-orphans: dry run (pass --apply to delete)");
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
    for (const t of rows) log(`${t.id}  ${t.kind.padEnd(7)} ${t.label}${t.isOwner ? "  isOwner=true" : ""}  owner=${t.owner}  created=${t.createdAt}  lastUsed=${t.lastUsedAt ?? "never"}`);
    return;
  }
  if (env.HUBD_API_KEY) throw new Error("HUBD_API_KEY is no longer supported; remove it and pair devices with `hubd pair`");
  if (args.command === "dev" && !isLoopback(args.host))
    log(`!!! WARNING: dev mode is binding to ${args.host} (--allow-network). This serves a COPY OF PRODUCTION DATA to the network, protected only by device tokens. !!!`);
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
      if (state === "incomplete") throw new Error(`${dataDir} is an INCOMPLETE snapshot (a pull did not finish); re-run \`hubd dev --snapshot <host> --data-dir ${dataDir}\` to retry, or use a fresh dir`);
    }
  } else dataDir = assertNotLiveMirror(args.dataDir!); // serve: no live mirror/den; /var/wolfpack is allowed (VPS hub)
  if (env.HUBD_CONSOLE_URL?.trim() || args.consoleUrl) {
    const cu = new URL(args.consoleUrl ?? env.HUBD_CONSOLE_URL!.trim());
    if (cu.protocol === "http:" && !isLoopback(cu.hostname)) log(`warning: the console URL ${cu.origin} is plain http on a non-loopback host; paired tokens travel to it in the clear. Use https (tailscale serve).`);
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
  const hub = await createHubServer({ dataDir, ...listen, curator, consoleUrl: args.consoleUrl ?? (env.HUBD_CONSOLE_URL?.trim() ? normalizeConsoleUrl(env.HUBD_CONSOLE_URL) : undefined), inboxRoot: env.HUBD_INBOX_ROOT?.trim() || undefined, receiptsRoot: env.HUBD_RECEIPTS_ROOT?.trim() || undefined, idempotencyKeepMs: idempotencyKeepMs(env), refuseLegacyTokens: /^(1|true|yes|on)$/i.test(env.HUBD_REFUSE_LEGACY_TOKENS?.trim() ?? ""), minClientVersion: env.HUBD_MIN_CLIENT_VERSION?.trim() || undefined, staticDir: env.HUBD_STATIC_DIR?.trim() || undefined, usageDir: env.HUBD_USAGE_DIR?.trim() || undefined, localLedgerDir: env.HUBD_LOCAL_LEDGER_DIR?.trim() || undefined, localMachine: env.HUBD_LOCAL_MACHINE?.trim() || undefined, registrySeed: { domainsYaml: args.seedDomains, wolfYamls: args.seedWolves } });
  if (args.command === "dev") log("hubd dev: DEV MODE. Writes are local-only to this snapshot and are NEVER pushed back to the source host.");
  log(`hubd listening on ${hub.url} (data dir ${dataDir})`);
  const notifier = startSdNotify({ env }); // systemd READY=1 + watchdog pings (work-wolfpack-94pN3co); no-op without NOTIFY_SOCKET
  const stop = () => {
    notifier.stop();
    void hub.close().then(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  // Opt-in (the desktop app sets it, with HUBD_CURATOR_POLL_MS=0): SIGUSR2 runs one bounded curation window. Unset: no handler, hubd as before.
  // SIGUSR2 is POSIX-only (macOS, Linux). A loopback route could replace the signal later.
  // A SIGUSR2 with no handler kills the process, so the handler must exist whenever the sender may signal: the desktop
  // supervisor's `curatorOn` (model.onnx present) and this registration (windowMax > 0 && curator.enabled) use the same inputs.
  if (windowMax > 0 && curator.enabled !== false) process.on("SIGUSR2", makeWindowHandler(() => hub.runCuratorOnce(), windowMax, log));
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
    void runCuratorWindow(runOnce, max, log).finally(() => { inWindow = false; });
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
      if (!r) { why = "off"; break; }
      processed += r.processed;
      remaining = r.remaining;
      if (r.outcome !== "ran") { why = r.outcome; break; }
      if (r.remaining === 0) { why = "empty"; break; }
    }
  } catch (e) {
    why = `error: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`;
  }
  log(`curator window done: processed=${processed} remaining=${remaining} stop=${why}`);
}

/**
 * The hub curator's options from env (see curator.ts): HUBD_CURATOR (unset = ON since F8; 0/false/off/no = off), HUBD_CURATOR_POLL_MS (default 60000,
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
    ...(env.HUBD_CURATOR_MODELS?.trim() ? { modelsFile: env.HUBD_CURATOR_MODELS.trim() } : {}),
    ...(env.HUBD_EMBED_URL?.trim() ? { embedUrl: env.HUBD_EMBED_URL.trim() } : {}),
    ...(env.HUBD_EMBED_MODEL?.trim() ? { embedModel: env.HUBD_EMBED_MODEL.trim() } : {}),
    autoRebuildPreview: /^(1|true|on|yes)$/i.test(env.WOLFPACK_KB_AUTO_REBUILD_PREVIEW?.trim() ?? ""),
    replaceDryRun: !/^(1|true|on|yes)$/i.test(env.WOLFPACK_KB_REPLACE_MISFITS?.trim() ?? ""),
  };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
