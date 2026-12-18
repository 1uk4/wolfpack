/**
 * `wolfpack hub ...` and `wolfpack device ...` (decision 0003). The `hubd` binary is gone: local verbs call hubd's
 * `main` in-process (loaded lazily, so ordinary commands never load hubd and its native modules), route verbs call the hub.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CliError } from "../cli/errors.js";
import { emit } from "../cli/output.js";
import { UsageError } from "../cli/parse.js";
import { realDeps, resolveClient, type ResolveDeps } from "../cli/resolve.js";
import type { Ctx, Flags } from "../cli/table.js";
import { callMaintenance } from "../core/hub-maintenance.js";
import { defaultLedgerDir, machineId } from "@wolfpack/usage";
import { hubServiceBackend, type ServiceBackend } from "../core/hub-service.js";

type Write = (chunk: string) => void;
const stdout: Write = (chunk) => void process.stdout.write(chunk);

const s = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" ? v : undefined);
const list = (v: unknown) => (Array.isArray(v) ? (v as string[]) : []);

/** Data dir for local verbs: --data-dir, else $WOLFPACK_HUB_DATA_DIR, else <pack state dir>/hub. */
export async function hubDataDir(flags: Flags): Promise<string> {
  const { packStateDir } = await import("@wolfpack/protocol/runtime-home");
  return s(flags["data-dir"]) ?? (process.env.WOLFPACK_HUB_DATA_DIR?.trim() || path.join(packStateDir(), "hub"));
}

/** Run a hubd verb in-process. hubd throws plain errors; map the ones with a known meaning to the exit table. */
async function hubd(argv: string[], log: (m: string) => void = console.log): Promise<void> {
  const { main } = await import("@wolfpack/hubd/cli");
  try {
    await main(argv, process.env, log);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/lock/i.test(msg) && /held|busy|stop/i.test(msg)) throw new CliError("not_ready", `${msg} (stop the hub first: wolfpack hub service stop)`);
    if (/--force/.test(msg)) throw new CliError("conflict", msg);
    if (/not empty/i.test(msg)) throw new CliError("conflict", msg);
    throw new CliError("failed", msg);
  }
}

/**
 * A one-shot local hubd verb. hubd prints through the `log` we hand it, so the lines are captured and then written once:
 * as the text hubd produced, or under --json as `{ output: [lines], ...extra }` (hubd returns no structured data; do not edit hubd for it).
 */
async function hubdVerb(ctx: Ctx, argv: string[], write: Write, extra?: (lines: string[]) => Record<string, unknown>): Promise<void> {
  const lines: string[] = [];
  await hubd(argv, (m) => void lines.push(m));
  if (!ctx.json && !lines.length) return;
  emit(ctx, write, { data: { ...(extra?.(lines) ?? {}), output: lines }, human: lines.join("\n") });
}

const opt = (name: string, v: unknown): string[] => (v === undefined || v === false ? [] : v === true ? [`--${name}`] : [`--${name}`, String(v)]);

const needYes = (ctx: Ctx, what: string) => {
  if (!ctx.yes) throw new UsageError(`${what} writes data: pass --yes (a dry run needs no --yes where the verb has --dry-run)`);
};

/**
 * `hub serve` is long-running. Human mode streams hubd's log lines to stdout. Under --json the log goes to stderr and stdout gets
 * exactly one line when the hub is listening: `{"url":"...","dataDir":"..."}`.
 */
export async function hubServe(ctx: Ctx, flags: Flags, write: Write = stdout): Promise<void> {
  const snapshot = s(flags.snapshot);
  const argv = [snapshot ? "dev" : "serve", "--data-dir", await hubDataDir(flags), ...opt("snapshot", snapshot), ...opt("port", num(flags.port)), ...opt("host", s(flags.host)),
    ...opt("socket", s(flags.socket)), ...opt("socket-mode", s(flags["socket-mode"])), ...opt("console-url", s(flags["console-url"])), ...opt("seed-domains", s(flags["seed-domains"])),
    ...list(flags["seed-wolf"]).flatMap((w) => ["--seed-wolf", w]), ...opt("allow-network", flags["allow-network"] === true ? true : undefined)];
  if (!ctx.json) return hubd(argv);
  await hubd(argv, (m) => {
    const hit = /^hubd listening on (\S+) \(data dir (.+)\)$/.exec(m);
    if (hit) emit(ctx, write, { data: { url: hit[1], dataDir: hit[2] }, human: m });
    else console.error(m);
  });
}

export function realServiceBackend(): ServiceBackend {
  return hubServiceBackend({
    platform: process.platform, home: os.homedir(), uid: process.getuid?.() ?? 0,
    nodePath: process.execPath, binPath: fileURLToPath(new URL("../bin/wolfpack.js", import.meta.url)),
    exec: (cmd, args) => { const r = spawnSync(cmd, args, { encoding: "utf8" }); return { status: r.status ?? 1, stdout: r.stdout ?? "" }; },
    fs: {
      mkdirp: (p) => void mkdirSync(p, { recursive: true }),
      write: (p, c) => { mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, c); },
      remove: (p) => rmSync(p, { force: true }),
      exists: (p) => existsSync(p),
    },
  });
}

export async function hubService(ctx: Ctx, action: string, flags: Flags, backend: ServiceBackend = realServiceBackend(), write: Write = stdout): Promise<number | void> {
  const { DEFAULT_HUBD_PORT } = await import("@wolfpack/protocol/runtime-home");
  const done = (data: Record<string, unknown>, human: string) => emit(ctx, write, { data, human });
  switch (action) {
    case "install": {
      // All-local: the hub also reads this machine's own usage ledger (ADR 0019).
      backend.install({ dataDir: await hubDataDir(flags), port: num(flags.port) ?? DEFAULT_HUBD_PORT, localLedgerDir: defaultLedgerDir(), localMachine: machineId() });
      return done({ action, ok: true, backend: backend.name }, `hub service installed (${backend.name}); start it with: wolfpack hub service start`);
    }
    case "start": backend.start(); return done({ action, ok: true }, "hub service started");
    case "stop": backend.stop(); return done({ action, ok: true }, "hub service stopped");
    case "status": {
      const st = backend.status();
      done({ status: st }, `hub service: ${st}`);
      return st === "running" ? 0 : 1;
    }
    case "logs": {
      if (ctx.json) throw new UsageError("hub service logs streams text and has no JSON form; drop --json");
      const { cmd, args } = backend.logs(num(flags.lines) ?? 50, flags.follow === true);
      return spawnSync(cmd, args, { stdio: "inherit" }).status ?? 1;
    }
    case "uninstall": backend.uninstall(); return done({ action, ok: true }, "hub service uninstalled");
    default: throw new UsageError(`unknown hub service action "${action}" (install|start|stop|status|logs|uninstall)`);
  }
}

export async function hubExport(ctx: Ctx, flags: Flags, write: Write = stdout): Promise<void> {
  const out = s(flags.out);
  if (!out) throw new UsageError("hub export needs --out <file.tar>");
  await hubdVerb(ctx, ["export", "--data-dir", await hubDataDir(flags), "--out", out], write);
}

export async function hubImport(ctx: Ctx, flags: Flags, write: Write = stdout): Promise<void> {
  const inp = s(flags.in);
  if (!inp) throw new UsageError("hub import needs --in <file.tar>");
  needYes(ctx, "hub import");
  await hubdVerb(ctx, ["import", "--data-dir", await hubDataDir(flags), "--in", inp], write);
}

export async function hubWorkOrphans(ctx: Ctx, flags: Flags, write: Write = stdout): Promise<void> {
  if (flags.apply === true) needYes(ctx, "hub work-orphans --apply");
  await hubdVerb(ctx, ["work-orphans", "--data-dir", await hubDataDir(flags), ...opt("apply", flags.apply), ...opt("force", flags.force)], write);
}

export async function hubWorkImport(ctx: Ctx, flags: Flags, write: Write = stdout): Promise<void> {
  if (flags["dry-run"] !== true) needYes(ctx, "hub work-import");
  const domains = s(flags.domains);
  await hubdVerb(ctx, ["work-import", "--data-dir", await hubDataDir(flags), ...opt("from-domains", s(flags["from-domains"])), ...opt("from-ledger", s(flags["from-ledger"])), ...opt("domains", domains), ...opt("dry-run", flags["dry-run"])], write);
}

export async function hubKbBackfill(ctx: Ctx, flags: Flags, write: Write = stdout): Promise<void> {
  if (flags["dry-run"] !== true) needYes(ctx, "hub kb-backfill");
  await hubdVerb(ctx, ["kb-backfill", "--data-dir", await hubDataDir(flags), ...opt("aliases", flags.aliases), ...opt("receipts", s(flags.receipts)), ...opt("inbox", s(flags.inbox)),
    ...opt("librarian-ledger", s(flags["librarian-ledger"])), ...opt("tz", s(flags.tz)), ...opt("dry-run", flags["dry-run"]), ...opt("force", flags.force)], write);
}

/** The maintenance routes return JSON already: it is the data, and the human form is the same document indented. */
const show = (ctx: Ctx, write: Write, v: unknown) => emit({ json: true }, write, { data: v, human: "" });

export async function hubKbRetire(ctx: Ctx, flags: Flags, write: Write = stdout): Promise<void> {
  const ids = list(flags.id);
  if (!ids.length) throw new UsageError("hub kb-retire needs at least one --id");
  if (flags["dry-run"] !== true) needYes(ctx, "hub kb-retire");
  show(ctx, write, await callMaintenance(ctx, "kb-retire", { ids, dryRun: flags["dry-run"] === true, force: flags.force === true }));
}

export async function hubRebuild(ctx: Ctx, args: string[], flags: Flags, write: Write = stdout): Promise<void> {
  const [sub, a, b] = args;
  if (sub !== "preview" && sub !== "apply" && sub !== "restore" && sub !== "ls") throw new UsageError("hub rebuild needs preview <domain> | apply <planId> | restore <domain> <stamp> | ls");
  if (sub === "preview" && !a) throw new UsageError("hub rebuild preview needs <domain>");
  if (sub === "apply" && !a) throw new UsageError("hub rebuild apply needs <planId>");
  if (sub === "restore" && (!a || !b)) throw new UsageError("hub rebuild restore needs <domain> <stamp>");
  if (sub === "apply" || sub === "restore") needYes(ctx, `hub rebuild ${sub}`);
  const body = {
    sub, ...(sub === "preview" || sub === "restore" ? { domain: a } : {}), ...(sub === "apply" ? { plan: a } : {}), ...(sub === "restore" ? { stamp: b } : {}),
    flags: { from: flags["from-scratch"] === true ? "scratch" : "current", allowCollapse: flags["allow-collapse"] === true, allowKmeansFallback: flags["allow-kmeans-fallback"] === true,
      applyCrossMoves: flags["apply-cross-moves"] === true, approvedCrossMoves: list(flags["approve-move"]) },
    wait: flags.wait === true,
  };
  show(ctx, write, await callMaintenance(ctx, "rebuild", body));
}

export async function devicePair(ctx: Ctx, flags: Flags, write: Write = stdout): Promise<void> {
  const kind = s(flags.kind) ?? "browser";
  await hubdVerb(ctx, ["pair", "--kind", kind, "--data-dir", await hubDataDir(flags), ...opt("host-id", s(flags["host-id"])), ...opt("url", s(flags.url)), ...opt("label", s(flags.label)),
    ...opt("signed", flags.signed), ...opt("owner", flags.owner)], write, (lines) => {
    const hit = /^pairing code: (\S+)\n.*expires (\S+)/.exec(lines[0] ?? "");
    return { kind, ...(hit ? { code: hit[1], expiresAt: hit[2] } : {}) };
  });
}

export async function deviceOwner(ctx: Ctx, args: string[], flags: Flags, write: Write = stdout): Promise<void> {
  const id = args[0];
  const tokenFile = s(flags["token-file"]);
  if (!id && !tokenFile) throw new UsageError("device owner needs <id> or --token-file");
  await hubdVerb(ctx, ["tokens", "owner", ...(id ? [id] : []), "--data-dir", await hubDataDir(flags), ...opt("unset", flags.unset), ...opt("token-file", tokenFile)], write);
}

export async function deviceLs(ctx: Ctx, write: Write = stdout, deps: ResolveDeps = realDeps()): Promise<void> {
  const { client } = resolveClient(ctx, deps);
  const devices = (await client.identity.listTokens()).items;
  const human = devices.length
    ? devices.map((d) => `${d.id}  ${String(d.kind).padEnd(7)} ${d.label}${d.self ? "  (this device)" : ""}  lastUsed=${d.lastUsedAt ?? "never"}`).join("\n")
    : "no devices";
  emit(ctx, write, { data: devices, human });
}

export async function deviceRevoke(ctx: Ctx, id: string, write: Write = stdout, deps: ResolveDeps = realDeps()): Promise<void> {
  needYes(ctx, "device revoke");
  const { client } = resolveClient(ctx, deps);
  const r = await client.identity.revokeToken({ path: { id } });
  emit(ctx, write, { data: r, human: `revoked ${r.revoked}${r.cascaded.length ? ` (and ${r.cascaded.length} it added)` : ""}` });
}
