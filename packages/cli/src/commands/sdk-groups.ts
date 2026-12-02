/**
 * The pack, machine, wolf and workspace verbs, on the SDK only (work-wolfpack-L8rghhd, 07-cli §3).
 * Every handler takes its SDK handles as `SdkDeps` (the table passes the real ones), prints through `emit`
 * (--json = exactly the SDK value) and throws CliError / V1ClientError; bin/wolfpack.ts maps those to exit codes.
 */
import fs from "node:fs";
import readline from "node:readline/promises";
import { createMachineOps, type MachineOps, type V1Api } from "@wolfpack/client";
import { STARTER_PACK_MODELS } from "@wolfpack/engine";
import { parse as yamlParse } from "yaml";
import { CliError } from "../cli/errors.js";
import { emit, type Rendered } from "../cli/output.js";
import { UsageError } from "../cli/parse.js";
import { resolveClient } from "../cli/resolve.js";
import type { Ctx } from "../cli/table.js";
import { loadConfig } from "../config.js";
import { c, table } from "../render.js";

export interface SdkDeps {
  client: V1Api;
  ops: MachineOps;
  hub: { baseUrl: string; token?: string };
  fetch?: typeof fetch;
  write: (s: string) => void;
  confirm: (question: string) => Promise<boolean>;
}
export interface Io { json: boolean; yes: boolean }

/** The real SDK handles for a command: hub and token from the global flags, direct agents from the machines this CLI knows. */
export function realSdkDeps(ctx: Ctx): SdkDeps {
  const r = resolveClient(ctx);
  const agents: Record<string, { baseUrl: string; apiKey: string }> = {};
  for (const [name, h] of Object.entries(loadConfig().hosts ?? {})) agents[name] = { baseUrl: `http://${h.address}:${h.port}`, apiKey: h.apiKey };
  return {
    client: r.client,
    ops: createMachineOps({ hub: { baseUrl: r.hub, token: r.token }, agents }),
    hub: { baseUrl: r.hub, token: r.token },
    write: (s) => void process.stdout.write(s),
    confirm: async (q) => {
      const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
      try { return /^y(es)?$/i.test((await rl.question(`${q} [y/N] `)).trim()); } finally { rl.close(); }
    },
  };
}

const show = <T>(d: SdkDeps, io: Io, r: Rendered<T>) => emit(io, d.write, r);
const names = (items: { id: string; name?: string }[]) => items.map((i) => i.name ?? i.id);

/** `--set a.b=c` pairs → dotted keys with JSON-typed values (a value that is not JSON stays a string). */
export function parseSets(sets: string[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const s of sets ?? []) {
    const i = s.indexOf("=");
    if (i <= 0) throw new UsageError(`--set wants key=value, got "${s}"`);
    const raw = s.slice(i + 1);
    let v: unknown = raw;
    try { v = JSON.parse(raw); } catch { /* plain string */ }
    out[s.slice(0, i)] = v;
  }
  return out;
}
const nest = (flat: Record<string, unknown>): Record<string, unknown> => {
  const root: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(flat)) {
    const parts = k.split(".");
    let at = root;
    for (const p of parts.slice(0, -1)) at = (at[p] ??= {}) as Record<string, unknown>;
    at[parts[parts.length - 1]!] = v;
  }
  return root;
};
function needSets(sets: string[] | undefined): Record<string, unknown> {
  const flat = parseSets(sets);
  if (!Object.keys(flat).length) throw new UsageError("nothing to change: pass --set key=value (repeatable)");
  return flat;
}
/** A destructive verb asks first; under --json there is nobody to ask, so --yes is required. */
async function confirmed(d: SdkDeps, io: Io, question: string): Promise<boolean> {
  if (io.yes) return true;
  if (io.json) throw new UsageError("this verb asks for confirmation; pass --yes with --json");
  return d.confirm(question);
}

// ── wolf ─────────────────────────────────────────────────────────────────────

export async function wolfLs(d: SdkDeps, io: Io): Promise<void> {
  const data = await d.client.wolves.list();
  show(d, io, { data, human: data.items.length ? `${table(["WOLF"], names(data.items).map((n) => [c.bold(n)]))}\n${c.dim(`${data.items.length} wolf(s)`)}` : "No wolves yet. Create one: wolfpack wolf add <name> <machine>" });
}

export async function wolfStatus(d: SdkDeps, io: Io, wolf: string, machine?: string): Promise<void> {
  const data = await d.ops.status({ wolf, machine });
  show(d, io, { data, human: table(["WOLF", "STATE"], data.wolves.map((w) => [w.name, w.state])) });
}

export async function wolfRestart(d: SdkDeps, io: Io, name: string): Promise<void> {
  const data = await d.client.wolves.restart({ path: { name } });
  show(d, io, { data, human: c.green(`✓ ${name} restarting`) });
}

export async function wolfRetire(d: SdkDeps, io: Io, name: string): Promise<void> {
  if (!(await confirmed(d, io, `Retire ${name}?`))) throw new CliError("cancelled", "cancelled", { exitCode: 130 });
  const data = await d.client.wolves.retire({ path: { name } });
  show(d, io, { data, human: c.green(`✓ ${name} retired`) + (data.released.length ? `\nreleased: ${data.released.join(", ")}` : "") });
}

export async function wolfAdd(d: SdkDeps, io: Io, name: string, machine: string | undefined): Promise<void> {
  if (!machine) throw new UsageError("wolf add needs a machine: wolfpack wolf add <name> <machine>");
  const data = await d.client.wolves.create({ body: { name, machine } });
  show(d, io, { data, human: c.green(`✓ wolf ${data.name ?? data.id} created on ${machine}`) });
}

export async function wolfModels(d: SdkDeps, io: Io, name: string): Promise<void> {
  const data = await d.client.wolves.get({ path: { name } });
  const rows = Object.entries(data.tierModels).map(([tier, model]) => [tier, model]);
  show(d, io, { data, human: table(["TIER", "MODEL"], rows) });
}

export async function wolfSet(d: SdkDeps, io: Io, name: string, sets: string[] | undefined): Promise<void> {
  const set = needSets(sets);
  const cur = await d.client.wolves.get({ path: { name } });
  const data = await d.client.wolves.update({ path: { name }, body: { set } }, { ifMatch: cur.etag });
  show(d, io, { data, human: c.green(`✓ ${name}: ${Object.keys(set).join(", ")} set`) });
}

export async function wolfPrompt(d: SdkDeps, io: Io, name: string, opts: { put?: string; file?: string }): Promise<void> {
  if (opts.put !== undefined || opts.file !== undefined) {
    if (!opts.file) throw new UsageError("wolf prompt --put needs --file <path>");
    const data = await d.client.wolves.putPrompts({ path: { name }, body: { text: fs.readFileSync(opts.file, "utf8") } });
    show(d, io, { data, human: c.green(`✓ prompt saved for ${name}`) });
    return;
  }
  const data = await d.client.wolves.listPrompts({ path: { name } });
  show(d, io, { data, human: data.prompts.map((p) => JSON.stringify(p)).join("\n") || "No prompts." });
}

// ── machine ──────────────────────────────────────────────────────────────────

export async function machineLs(d: SdkDeps, io: Io): Promise<void> {
  const data = await d.client.machines.list();
  show(d, io, { data, human: data.items.length ? table(["MACHINE"], names(data.items).map((n) => [n])) : "No machines registered." });
}

export async function machineRm(d: SdkDeps, io: Io, name: string): Promise<void> {
  if (!(await confirmed(d, io, `Remove machine ${name}?`))) throw new CliError("cancelled", "cancelled", { exitCode: 130 });
  const data = await d.client.machines.delete({ path: { id: name } });
  show(d, io, { data, human: c.green(`✓ machine ${name} removed`) });
}

export async function machineKeyAck(d: SdkDeps, io: Io, name: string, fingerprint: string): Promise<void> {
  const data = await d.client.machines.ackKey({ path: { id: name }, body: { fingerprint } });
  show(d, io, { data, human: c.green(`✓ key acknowledged for ${name}`) });
}

/** Streams lines to stdout as they arrive (one JSON string per line under --json). */
export async function machineLogs(d: SdkDeps, io: Io, machine: string, target: string | undefined, opts: { follow?: boolean; lines?: number; signal?: AbortSignal } = {}): Promise<void> {
  if (!target) throw new UsageError("machine logs needs a service or wolf: wolfpack machine logs <machine> <service|wolf>");
  for await (const line of d.ops.logs({ machine, service: target, lines: opts.lines, follow: opts.follow }, { signal: opts.signal })) {
    d.write(io.json ? `${JSON.stringify(line)}\n` : `${line}\n`);
  }
}

// ── pack ─────────────────────────────────────────────────────────────────────

export async function packShow(d: SdkDeps, io: Io): Promise<void> {
  const data = await d.client.pack.get();
  show(d, io, { data, human: `revision ${data.revision}\n${JSON.stringify(data.pack, null, 2)}` });
}

export async function packEdit(d: SdkDeps, io: Io, sets: string[] | undefined): Promise<void> {
  const patch = nest(needSets(sets));
  const data = await d.client.pack.patch({ body: { patch } });
  show(d, io, { data, human: c.green(`✓ pack updated (revision ${data.revision})`) });
}

/** Replace the pack with the document in a JSON or YAML file. Machines pick it up from the hub; nothing is deployed over SSH. */
export async function packApply(d: SdkDeps, io: Io, file: string | undefined): Promise<void> {
  if (!file) throw new UsageError("pack apply needs --file <pack.yaml|pack.json>");
  const doc = yamlParse(fs.readFileSync(file, "utf8")) as unknown;
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new UsageError(`${file} must hold a pack document (a mapping)`);
  const data = await d.client.pack.put({ body: { pack: doc as Record<string, unknown> } });
  show(d, io, { data, human: c.green(`✓ pack applied (revision ${data.revision})`) });
}

/** First-time setup: write the engine's starter model tiers into an empty pack (pack.put). A pack that already has models is left alone. */
export async function packInit(d: SdkDeps, io: Io): Promise<void> {
  const cur = await d.client.pack.get();
  const pack = (cur.pack ?? {}) as Record<string, unknown>;
  if (pack.models) return show(d, io, { data: { created: false, revision: cur.revision }, human: `pack already has models (revision ${cur.revision}); nothing to do` });
  const data = await d.client.pack.put({ body: { pack: { ...pack, models: structuredClone(STARTER_PACK_MODELS) } } });
  show(d, io, { data: { created: true, revision: data.revision }, human: c.green(`✓ starter pack written (revision ${data.revision})`) });
}

// ── workspace ────────────────────────────────────────────────────────────────

export async function workspaceLs(d: SdkDeps, io: Io): Promise<void> {
  const data = await d.client.workspaces.list();
  show(d, io, { data, human: data.items.length ? table(["WORKSPACE"], names(data.items).map((n) => [n])) : "No workspaces." });
}

export async function workspaceShow(d: SdkDeps, io: Io, id: string): Promise<void> {
  const data = await d.client.workspaces.get({ path: { id } });
  show(d, io, { data, human: JSON.stringify(data, null, 2) });
}

export async function workspaceSet(d: SdkDeps, io: Io, id: string, sets: string[] | undefined): Promise<void> {
  const settings = nest(needSets(sets));
  const data = await d.client.workspaces.update({ path: { id }, body: { settings } });
  show(d, io, { data, human: c.green(`✓ workspace ${id} updated`) });
}

/**
 * Read-only hygiene check, run by the hub (decision 0003): GET /v1/workspaces/:id/doctor. The SDK has no method for it yet,
 * so this is a plain request with the same hub and token. A hub that does not serve the route answers 404/405/501: not_ready.
 */
export async function workspaceDoctor(d: SdkDeps, io: Io, id: string): Promise<void> {
  const res = await (d.fetch ?? fetch)(`${d.hub.baseUrl.replace(/\/+$/, "")}/v1/workspaces/${encodeURIComponent(id)}/doctor`, {
    headers: d.hub.token ? { Authorization: `Bearer ${d.hub.token}` } : {},
  });
  if ([404, 405, 501].includes(res.status)) throw new CliError("not_ready", "workspace doctor needs the hub doctor route (GET /v1/workspaces/:id/doctor), which this hub does not serve yet");
  if (!res.ok) {
    let code = "failed"; let message = `HTTP ${res.status}`;
    try { const b = (await res.json()) as { code?: string; message?: string }; code = b.code ?? code; message = b.message ?? message; } catch { /* no body */ }
    throw new CliError(code, message);
  }
  const data = (await res.json()) as { findings?: { text?: string }[] };
  show(d, io, { data, human: data.findings?.length ? data.findings.map((f, i) => `${i + 1}. ${f.text ?? JSON.stringify(f)}`).join("\n") : "No findings." });
}
