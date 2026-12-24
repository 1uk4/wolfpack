/**
 * The pack, machine, wolf and workspace verbs, on the SDK only (work-wolfpack-L8rghhd, 07-cli §3).
 * Every handler takes its SDK handles as `SdkDeps` (the table passes the real ones), prints through `emit`
 * (--json = exactly the SDK value) and throws CliError / V1ClientError; bin/wolfpack.ts maps those to exit codes.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { createMachineOps, V1ClientError, type MachineOps, type V1Api } from "@wolfpack/client";
import { STARTER_PACK_MODELS } from "@wolfpack/engine";
import { findWorkspaceFile, readWorkspaceFile, WorkspaceFileError, type WorkspaceFile } from "@wolfpack/workspaces";
import { parse as yamlParse } from "yaml";
import { CliError } from "../cli/errors.js";
import { emit, type Rendered } from "../cli/output.js";
import { UsageError } from "../cli/parse.js";
import { realDeps, resolveClient, type ResolveDeps } from "../cli/resolve.js";
import type { Ctx } from "../cli/table.js";
import { c, table } from "../core/render.js";

export interface SdkDeps {
  client: V1Api;
  ops: MachineOps;
  hub: { baseUrl: string; token?: string };
  fetch?: typeof fetch;
  write: (s: string) => void;
  confirm: (question: string) => Promise<boolean>;
}
export interface Io {
  json: boolean;
  yes: boolean;
}

/** The real SDK handles for a command: hub and token from the global flags. Machines are reached through the hub only. */
export function realSdkDeps(ctx: Ctx, joinedHub?: ResolveDeps["joinedHub"]): SdkDeps {
  const r = resolveClient(ctx, { ...realDeps(), joinedHub });
  return {
    client: r.client,
    ops: createMachineOps({ hub: { baseUrl: r.hub, token: r.token } }),
    hub: { baseUrl: r.hub, token: r.token },
    write: (s) => void process.stdout.write(s),
    confirm: async (q) => {
      const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
      try {
        return /^y(es)?$/i.test((await rl.question(`${q} [y/N] `)).trim());
      } finally {
        rl.close();
      }
    },
  };
}

const show = <T>(d: SdkDeps, io: Io, r: Rendered<T>) => emit(io, d.write, r);
const names = (items: { id: string; name?: string }[]) => items.map((i) => i.name ?? i.id);

const UNSAFE_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * `--set a.b=c` pairs → dotted keys with JSON-typed values: numbers, true/false, null (deletes the key in a merge patch), objects and
 * arrays parse as JSON; anything else stays a string. To force a string that looks like JSON, quote it: model='"1.0"'.
 * Rejects unsafe path segments and two pairs that disagree about a key being a value or an object (a=1 with a.b=2).
 */
export function parseSets(sets: string[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const s of sets ?? []) {
    const i = s.indexOf("=");
    if (i <= 0) throw new UsageError(`--set wants key=value, got "${s}"`);
    const key = s.slice(0, i);
    const parts = key.split(".");
    if (parts.some((p) => !p || UNSAFE_SEGMENTS.has(p)))
      throw new UsageError(`--set key "${key}" has an empty or reserved segment (__proto__, constructor, prototype)`);
    const raw = s.slice(i + 1);
    let v: unknown = raw;
    try {
      v = JSON.parse(raw);
    } catch {
      /* plain string */
    }
    for (const other of Object.keys(out)) {
      if (other === key || other.startsWith(`${key}.`) || key.startsWith(`${other}.`))
        throw new UsageError(`--set keys "${other}" and "${key}" collide: one sets a value, the other a key inside it`);
    }
    out[key] = v;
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

/**
 * Every pack, machine and wolf write sends the ETag it just read as If-Match (decision 0015). A stale one is a 409: it is
 * reported as a conflict and never retried, because a second write would overwrite a change the user has not seen.
 */
export async function guarded<T>(what: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof V1ClientError && (e.code === "precondition_failed" || e.code === "precondition_required" || e.code === "conflict")) {
      const etag = typeof e.details?.etag === "string" ? ` (now ${e.details.etag})` : "";
      throw new CliError("conflict", `the ${what} changed since it was read${etag}; nothing was written. Run the command again to work from the new state.`);
    }
    throw e;
  }
}
const entryName = (e: Record<string, unknown>) => String(e.name ?? e.id ?? "");

export async function wolfLs(d: SdkDeps, io: Io): Promise<void> {
  const data = await d.client.wolves.list();
  show(d, io, {
    data,
    human: data.items.length
      ? `${table(
          ["WOLF"],
          names(data.items).map((n) => [c.bold(n)]),
        )}\n${c.dim(`${data.items.length} wolf(s)`)}`
      : "No wolves yet. Create one: wolfpack wolf add <name> <machine>",
  });
}

export async function wolfStatus(d: SdkDeps, io: Io, wolf: string, machine?: string): Promise<void> {
  const data = await d.ops.status({ wolf, machine });
  show(d, io, {
    data,
    human: table(
      ["WOLF", "STATE"],
      data.wolves.map((w) => [w.name, w.state]),
    ),
  });
}

/** Restarts the wolf's service on its machine (the hub relays the call to the wolf). A machine that is offline is exit 8. */
export async function wolfRestart(d: SdkDeps, io: Io, name: string): Promise<void> {
  const data = await d.client.wolves.restart({ path: { name } });
  show(d, io, { data, human: c.green(`✓ ${name} restarting`) });
}

/**
 * Lists the wolf's prompts. `--put <id> --file` replaces one: it reads the prompt's current etag and sends it as If-Match,
 * so a prompt edited meanwhile is a conflict, not an overwrite.
 */
export async function wolfPrompt(d: SdkDeps, io: Io, name: string, opts: { put?: string; file?: string }): Promise<void> {
  if (opts.put !== undefined || opts.file !== undefined) {
    if (!opts.put || !opts.file)
      throw new UsageError("wolf prompt --put needs a prompt id and --file <path>: wolfpack wolf prompt <wolf> --put <id> --file <path>");
    const text = fs.readFileSync(opts.file, "utf8");
    const data = await guarded(`prompt ${opts.put}`, async () => {
      const cur = (await d.client.wolves.listPrompts({ path: { name } })).prompts.find((p) => p.id === opts.put);
      if (!cur) throw new CliError("not_found", `${name} has no prompt "${opts.put}" (list them: wolfpack wolf prompt ${name})`);
      if (!cur.editable) throw new UsageError(`prompt ${opts.put} is read-only`);
      return d.client.wolves.putPrompts({ path: { name, id: opts.put! }, body: { text } }, { ifMatch: cur.etag });
    });
    show(d, io, { data, human: c.green(`✓ prompt ${opts.put} saved for ${name}`) });
    return;
  }
  const data = await d.client.wolves.listPrompts({ path: { name } });
  show(d, io, {
    data,
    human: data.prompts.length
      ? table(
          ["ID", "SOURCE", "EDITABLE"],
          data.prompts.map((p) => [p.id, p.source, p.editable ? "yes" : "no"]),
        )
      : "No prompts.",
  });
}

/** The wolf's open work goes to `owner` (or the wolf named by reassignTo); the reply lists what was reassigned and released. */
export async function wolfRetire(d: SdkDeps, io: Io, name: string, reassignTo?: string): Promise<void> {
  if (!(await confirmed(d, io, `Retire ${name}?`))) throw new CliError("cancelled", "cancelled", { exitCode: 130 });
  const data = await guarded(`wolf ${name}`, async () => {
    const cur = await d.client.wolves.get({ path: { name } });
    return d.client.wolves.retire({ path: { name }, ...(reassignTo ? { body: { reassignTo } } : {}) }, { ifMatch: cur.etag });
  });
  const lines = [c.green(`✓ ${name} retired`)];
  if (data.reassigned.length) lines.push(`reassigned: ${data.reassigned.join(", ")}`);
  if (data.released.length) lines.push(`released: ${data.released.join(", ")}`);
  show(d, io, { data, human: lines.join("\n") });
}

export interface WolfAddOptions {
  domain?: string;
  model?: string;
  /** This machine's hub host id (the local workerd's hub.json): the machine when none is named. */
  localMachine?: string;
}

/** Turn a wolf add failure into a usage error when the cause is a worker token (403 on create) or an unreachable hub; otherwise return it unchanged. */
function explainWolfAddError(e: unknown, o: { hub: string; name: string; thisMachine: string; creating: boolean }): unknown {
  if (o.creating && e instanceof V1ClientError && e.status === 403)
    return new UsageError(
      `this token cannot create wolves (${o.hub} refused it: forbidden). Wolves are created from an owner device: run there \`wolfpack wolf add ${o.name} --machine ${o.thisMachine}\`, or here with \`--hub <url> --token <owner token>\``,
    );
  if (e instanceof TypeError && /fetch failed|ECONNREFUSED/.test(`${e.message} ${String((e.cause as Error | undefined)?.message ?? "")}`))
    return new UsageError(`cannot reach the hub at ${o.hub} (${e.message}: is it running?); point at another with --hub <url> or --profile <name>`);
  return e;
}

/** Create a wolf on a machine (default: this one). The hub writes the pack; that machine's workerd then creates and starts it (docs/architecture/workerd.md). */
export async function wolfAdd(d: SdkDeps, io: Io, name: string, machineArg: string | undefined, opts: WolfAddOptions = {}): Promise<void> {
  const machine = machineArg ?? opts.localMachine;
  if (!machine)
    throw new UsageError("wolf add needs a machine: --machine <name> (this machine is unknown: no paired workerd hub.json; run `wolfpack join` first)");
  let data: Awaited<ReturnType<V1Api["wolves"]["create"]>>;
  // Fail fast before any pack write: the paired machine starts the wolf when it picks up the new pack revision (no SSH, no agent).
  let creating = false;
  try {
    const known = (await d.client.machines.list()).machines.find((m) => entryName(m) === machine);
    if (known?.link === "offline")
      throw new V1ClientError("machine_offline", `machine ${machine} is offline; the wolf was not created (check: wolfpack machine ls)`);
    data = await guarded("pack", async () => {
      const cur = await d.client.pack.get();
      creating = true;
      return d.client.wolves.create(
        { body: { name, machine, ...(opts.domain ? { domain: opts.domain } : {}), ...(opts.model ? { model: opts.model } : {}) } },
        { ifMatch: cur.etag },
      );
    });
  } catch (e) {
    // `opts.localMachine ?? machine` names this machine for the owner-side hint.
    throw explainWolfAddError(e, { hub: d.hub?.baseUrl ?? "the hub", name, thisMachine: opts.localMachine ?? machine, creating });
  }
  show(d, io, { data, human: c.green(`✓ wolf ${entryName(data.wolf) || name} created on ${machine}`) });
}

export async function wolfModels(d: SdkDeps, io: Io, name: string): Promise<void> {
  const data = await d.client.wolves.get({ path: { name } });
  const tiers = (data.wolf.tiers ?? {}) as Record<string, { model?: string } | undefined>;
  const rows = ["main", "smart", "fast"].map((tier) => [tier, tiers[tier]?.model ?? c.dim("(pack default)")]);
  show(d, io, { data, human: table(["TIER", "MODEL"], rows) });
}

/** `--set a.b=c` becomes an RFC 7396 merge patch: a value of null deletes the key. */
export async function wolfSet(d: SdkDeps, io: Io, name: string, sets: string[] | undefined): Promise<void> {
  const flat = needSets(sets);
  const patch = nest(flat);
  const data = await guarded(`wolf ${name}`, async () => {
    const cur = await d.client.wolves.get({ path: { name } });
    return d.client.wolves.update({ path: { name }, body: patch }, { ifMatch: cur.etag });
  });
  show(d, io, { data, human: c.green(`✓ ${name}: ${Object.keys(flat).join(", ")} set`) });
}

// ── machine ──────────────────────────────────────────────────────────────────

export async function machineLs(d: SdkDeps, io: Io): Promise<void> {
  const data = await d.client.machines.list();
  show(d, io, {
    data,
    human: data.machines.length
      ? table(
          ["MACHINE", "LINK"],
          data.machines.map((m) => [entryName(m), String(m.link ?? "unknown")]),
        )
      : "No machines registered.",
  });
}

// ── presence ─────────────────────────────────────────────────────────────────

const ago = (s: number) =>
  s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`;

/** Who is up right now: machines (link, last report), wolves (state, thread focus) and consoles. --json is the hub value as is. */
export async function presenceShow(d: SdkDeps, io: Io): Promise<void> {
  const data = await d.client.presence.get();
  const machines = table(
    ["MACHINE", "LINK", "LAST SEEN"],
    data.machines.map((m) => [m.machine ?? m.id, m.link, ago(m.ageS)]),
  );
  const focus = (w: (typeof data.wolves)[number]) =>
    w.threads.flatMap((t) => (t.focus ? [`${t.focus.workspace}/${t.focus.itemId ?? "-"}`] : [])).join(", ") || "-";
  // A wolf's state is only as fresh as its machine's last report: on an offline machine it is the last known one.
  const down = new Set(data.machines.filter((m) => m.link === "offline").map((m) => m.machine ?? m.id));
  const wolfState = (w: (typeof data.wolves)[number]) => (down.has(w.machine) ? `offline (last: ${w.state})` : w.state);
  const wolves = data.wolves.length
    ? table(
        ["WOLF", "STATE", "FOCUS", "MACHINE"],
        data.wolves.map((w) => [w.name, wolfState(w), focus(w), w.machine]),
      )
    : c.dim("no wolves reported");
  const consoles = data.consoles.length
    ? `\n\n${table(
        ["CONSOLE", "MACHINE", "LAST SEEN"],
        data.consoles.map((x) => [x.id, x.machine, ago(x.ageS)]),
      )}`
    : "";
  show(d, io, { data, human: `${machines}\n\n${wolves}${consoles}` });
}

export async function machineKeyAck(d: SdkDeps, io: Io, name: string, fingerprint: string): Promise<void> {
  const data = await d.client.machines.ackKey({ path: { id: name }, body: { fingerprint } });
  show(d, io, { data, human: c.green(`✓ key acknowledged for ${name}`) });
}

/** Streams lines to stdout as they arrive (one JSON string per line under --json). */
export async function machineLogs(
  d: SdkDeps,
  io: Io,
  machine: string,
  target: string | undefined,
  opts: { follow?: boolean; lines?: number; signal?: AbortSignal } = {},
): Promise<void> {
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
  const data = await guarded("pack", async () => d.client.pack.patch({ body: { patch } }, { ifMatch: (await d.client.pack.get()).etag }));
  show(d, io, { data, human: c.green(`✓ pack updated (revision ${data.revision})`) });
}

/** Replace the pack with the document in a JSON or YAML file. Machines pick it up from the hub; nothing is deployed over SSH. */
export async function packApply(d: SdkDeps, io: Io, file: string | undefined): Promise<void> {
  if (!file) throw new UsageError("pack apply needs --file <pack.yaml|pack.json>");
  const doc = yamlParse(fs.readFileSync(file, "utf8")) as unknown;
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new UsageError(`${file} must hold a pack document (a mapping)`);
  const data = await guarded("pack", async () =>
    d.client.pack.put({ body: { pack: doc as Record<string, unknown> } }, { ifMatch: (await d.client.pack.get()).etag }),
  );
  show(d, io, { data, human: c.green(`✓ pack applied (revision ${data.revision})`) });
}

/** First-time setup: write the engine's starter model tiers into an empty pack (pack.put). A pack that already has models is left alone. */
export async function packInit(d: SdkDeps, io: Io): Promise<void> {
  const cur = await d.client.pack.get();
  const pack = (cur.pack ?? {}) as Record<string, unknown>;
  if (pack.models)
    return show(d, io, { data: { created: false, revision: cur.revision }, human: `pack already has models (revision ${cur.revision}); nothing to do` });
  const data = await guarded("pack", () =>
    d.client.pack.put({ body: { pack: { ...pack, models: structuredClone(STARTER_PACK_MODELS) } } }, { ifMatch: cur.etag }),
  );
  show(d, io, { data: { created: true, revision: data.revision }, human: c.green(`✓ starter pack written (revision ${data.revision})`) });
}

// ── workspace ────────────────────────────────────────────────────────────────

export async function workspaceLs(d: SdkDeps, io: Io): Promise<void> {
  const data = await d.client.workspaces.list();
  show(d, io, {
    data,
    human: data.items.length
      ? table(
          ["WORKSPACE"],
          names(data.items).map((n) => [n]),
        )
      : "No workspaces.",
  });
}

/** Create a workspace: the registry entry, its KB folder and the default shape (owner token). Replaces the old registry-domain POST. */
export async function workspaceAdd(d: SdkDeps, io: Io, name: string, label?: string): Promise<void> {
  const data = await guarded(`workspace ${name}`, () => d.client.workspaces.create({ body: { name, ...(label ? { label } : {}) } }));
  show(d, io, { data, human: c.green(`✓ workspace ${data.id} created`) });
}

/** Delete a workspace's registry entry and shape; the KB folder stays. The hub refuses while a wolf still subscribes. */
export async function workspaceRm(d: SdkDeps, io: Io, name: string): Promise<void> {
  if (!(await confirmed(d, io, `Delete workspace ${name}? Its KB folder stays on disk.`))) throw new CliError("cancelled", "cancelled", { exitCode: 130 });
  const data = await guarded(`workspace ${name}`, () => d.client.workspaces.delete({ path: { id: name } }));
  show(d, io, { data, human: c.green(`✓ workspace ${data.deleted} deleted`) });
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

/** Where `workspace push` records the hub revision a file was last synced at, next to the file (client side only). */
const syncMarker = (file: string) => path.join(path.dirname(file), ".wolfpack", "workspace-sync.json");
function readMarker(file: string): number | undefined {
  try {
    const n = (JSON.parse(fs.readFileSync(syncMarker(file), "utf8")) as { revision?: unknown }).revision;
    return typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : undefined;
  } catch {
    return undefined;
  }
}

function loadFile(file: string | undefined): { path: string; file: WorkspaceFile } {
  const at = file ? path.resolve(file) : findWorkspaceFile(process.cwd());
  if (!at || !fs.existsSync(at)) throw new CliError("not_found", file ? `no workspace file at ${at}` : "no workspace.yaml found here or above (use --file)");
  try {
    return { path: at, file: readWorkspaceFile(at) };
  } catch (e) {
    if (e instanceof WorkspaceFileError) throw new CliError("invalid", `${at} is invalid:\n  - ${e.issues.join("\n  - ")}`, { exitCode: 2 });
    throw e;
  }
}

/**
 * Push a workspace.yaml to the hub (01 Sync): one way, versioned. The push is based on the revision the file was last synced at
 * (the marker `workspace push` leaves next to the file; none = the hub's current revision, a first push). The hub refuses a stale
 * base; the hub keeps its gates and roles, the file wins on everything else.
 */
export async function workspacePush(d: SdkDeps, io: Io, id: string | undefined, file?: string): Promise<void> {
  const { path: at, file: wf } = loadFile(file);
  const name = id ?? wf.domain;
  if (name !== wf.domain) throw new CliError("invalid", `${at} is the file of workspace "${wf.domain}", not "${name}"`, { exitCode: 2 });
  const hub = await d.client.workspaces.get({ path: { id: name } });
  const based = readMarker(at) ?? hub.revision ?? 0;
  try {
    const data = await d.client.workspaces.putShape({ path: { id: name }, body: { shape: { ...structuredClone(wf.shape), basedOnRevision: based } as never } });
    fs.mkdirSync(path.dirname(syncMarker(at)), { recursive: true });
    fs.writeFileSync(syncMarker(at), JSON.stringify({ revision: data.revision }) + "\n");
    show(d, io, { data, human: c.green(`✓ workspace ${name} pushed (revision ${data.revision})`) });
  } catch (e) {
    if (e instanceof V1ClientError && e.code === "conflict") {
      throw new CliError(
        "conflict",
        `stale push: the hub shape of ${name} moved past revision ${based}. Review \`wolfpack workspace show ${name}\`, merge its changes into ${at}, delete .wolfpack/workspace-sync.json next to it and push again. Nothing was written.`,
      );
    }
    throw e;
  }
}

/** Read-only check of a workspace.yaml against the hub (SDK only): invalid file, stale base revision, shape differing from the hub. Findings are not an error. */
export async function workspaceDoctor(d: SdkDeps, io: Io, id: string, file?: string): Promise<void> {
  const hub = await d.client.workspaces.get({ path: { id } });
  const findings: { code: string; text: string }[] = [];
  const at = file ? path.resolve(file) : findWorkspaceFile(process.cwd());
  if (!at || !fs.existsSync(at))
    findings.push({ code: "no_file", text: "no workspace.yaml found here or above: this wolf uses the wolf.yaml fallback until one exists" });
  else {
    let wf: WorkspaceFile | undefined;
    try {
      wf = readWorkspaceFile(at);
    } catch (e) {
      if (!(e instanceof WorkspaceFileError)) throw e;
      for (const issue of e.issues) findings.push({ code: "invalid", text: `${at}: ${issue}` });
    }
    if (wf) {
      if (wf.domain !== id) findings.push({ code: "wrong_workspace", text: `${at} describes "${wf.domain}", not "${id}"` });
      const marker = readMarker(at);
      if (hub.revision === null || !hub.shape) findings.push({ code: "not_pushed", text: "the hub holds no shape for this workspace yet: run workspace push" });
      else {
        if (marker === undefined) findings.push({ code: "never_pushed", text: "this file was never pushed from here: run workspace push" });
        else if (marker !== hub.revision)
          findings.push({ code: "stale", text: `stale: the file was last synced at revision ${marker}, the hub is at ${hub.revision}` });
        const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
        const f = wf.shape;
        const diffs = [
          !same(f.kinds, hub.shape.kinds) && "kinds",
          !same(f.stages, hub.shape.stages) && "stages",
          !same(f.placement, hub.shape.placement) && "placement",
          f.adapter.kind !== hub.shape.adapter.kind && "adapter",
        ].filter(Boolean);
        if (diffs.length) findings.push({ code: "differs", text: `the file differs from the hub in: ${diffs.join(", ")} (run workspace push)` });
      }
    }
  }
  const data = { findings };
  show(d, io, { data, human: findings.length ? findings.map((f, i) => `${i + 1}. ${f.text}`).join("\n") : "No findings." });
}
