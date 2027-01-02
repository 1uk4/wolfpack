/**
 * `workspace instructions pull|push|seed <ws>` (work-wolfpack-n22Bbls, decision 0119): sync a workspace's hub-held
 * instructions and standards with local markdown files, SDK only. A state file next to the files records each doc's revision.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { V1ClientError } from "@wolfpack/client";
import { findWorkspaceFile, readWorkspaceFile } from "@wolfpack/workspaces";
import { CliError } from "../cli/errors.js";
import { emit } from "../cli/output.js";
import { UsageError } from "../cli/parse.js";
import { c } from "../core/render.js";
import type { Io, SdkDeps } from "./sdk-groups.js";

const STATE = ".state.json";
const NAME_RE = /^[a-z0-9][a-z0-9_-]*$/;
type State = Record<string, number>;

const TOP = ["instructions", "rules"];
const fileOf = (dir: string, name: string) => (TOP.includes(name) ? path.join(dir, `${name}.md`) : path.join(dir, "standards", `${name}.md`));
const defaultDir = (ws: string) => path.resolve(process.cwd(), ".wolfpack", "instructions", ws);
const readState = (dir: string): State => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, STATE), "utf8")) as State;
  } catch {
    return {};
  }
};
const writeState = (dir: string, s: State) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, STATE), JSON.stringify(s, null, 2) + "\n");
};
/** Sidecar of sha256 per pulled doc text, so a later pull can tell local edits from untouched files. */
const PULLED = ".pulled.json";
const sha = (t: string) => crypto.createHash("sha256").update(t).digest("hex");
const readPulled = (dir: string): Record<string, string> => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, PULLED), "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
};
const isLink = (f: string) => {
  try {
    return fs.lstatSync(f).isSymbolicLink();
  } catch {
    return false;
  }
};
const say = (d: SdkDeps, io: Io, data: unknown, lines: string[]) => emit(io, d.write, { data, human: lines.join("\n") });

/** Local docs: instructions.md, rules.md and standards/*.md (names lower-cased on the way up; a name that is still invalid is an error). */
function localDocs(dir: string, warn: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const add = (name: string, file: string) => {
    if (fs.lstatSync(file).isSymbolicLink()) {
      warn.push(`! ${file} skipped: symlinks are not uploaded`);
      return;
    }
    const n = name.toLowerCase();
    if (n !== "instructions" && !NAME_RE.test(n))
      throw new CliError("invalid", `${file}: "${name}" is not a valid standard name (a-z, 0-9, _ and -)`, { exitCode: 2 });
    out.set(n, fs.readFileSync(file, "utf8"));
  };
  for (const name of TOP) {
    const top = fileOf(dir, name);
    if (fs.existsSync(top) || isLink(top)) add(name, top);
  }
  const sd = path.join(dir, "standards");
  if (fs.existsSync(sd))
    for (const f of fs.readdirSync(sd).sort()) {
      if (!f.endsWith(".md")) continue;
      if (f.toLowerCase() === "rules.md") warn.push(`! ${path.join(sd, f)} skipped: workspace rules are rules.md`);
      else add(f.slice(0, -3), path.join(sd, f));
    }
  return out;
}

function shortDiff(hub: string, local: string): string {
  const h = hub.split("\n"),
    l = local.split("\n");
  const out: string[] = [];
  for (let i = 0; i < Math.max(h.length, l.length) && out.length < 20; i++) {
    if (h[i] === l[i]) continue;
    if (h[i] !== undefined) out.push(`  - ${h[i]}`);
    if (l[i] !== undefined) out.push(`  + ${l[i]}`);
  }
  return out.join("\n");
}

/** Keep the hub's instructionsSource in line with workspace.yaml (adapter.config.instructions; a folder adapter holds them on the hub). */
async function mirrorSource(d: SdkDeps, ws: string): Promise<string | undefined> {
  const at = findWorkspaceFile(process.cwd());
  if (!at) return undefined;
  let wf;
  try {
    wf = readWorkspaceFile(at);
  } catch {
    return undefined;
  }
  if (wf.domain !== ws) return undefined;
  const want = wf.adapter.config.instructions;
  if (!want) return undefined;
  const hub = await d.client.workspaces.get({ path: { id: ws } });
  if (hub.instructionsSource === want) return undefined;
  await d.client.workspaces.update({ path: { id: ws }, body: { settings: { instructionsSource: want } } });
  return want;
}

export async function instructionsPull(d: SdkDeps, io: Io, ws: string, dirFlag?: string, force?: boolean): Promise<void> {
  const dir = dirFlag ? path.resolve(dirFlag) : defaultDir(ws);
  const m = await d.client.workspaces.instructionsList({ path: { id: ws }, query: { text: "1" } });
  const docs = [...(m.instructions ? [m.instructions] : []), ...m.standards].filter((x) => !x.deleted);
  const state: State = {};
  const pulled = readPulled(dir);
  if (!force) {
    const edited = docs.filter((doc) => {
      const f = fileOf(dir, doc.name);
      if (!fs.existsSync(f)) return false;
      const local = fs.readFileSync(f, "utf8");
      return pulled[doc.name] === undefined ? local !== (doc.text ?? "") : sha(local) !== pulled[doc.name];
    });
    if (edited.length)
      throw new CliError("invalid", `local edits would be overwritten: ${edited.map((x) => fileOf(dir, x.name)).join(", ")}. Push them or pass --force`, {
        exitCode: 2,
      });
  }
  const hashes: Record<string, string> = {};
  const notes: string[] = [];
  const before = readState(dir);
  for (const name of new Set([...Object.keys(before), ...Object.keys(pulled)])) {
    const f = fileOf(dir, name);
    if (docs.some((x) => x.name === name) || !fs.existsSync(f)) continue;
    if (pulled[name] !== undefined && sha(fs.readFileSync(f, "utf8")) === pulled[name]) {
      fs.rmSync(f);
      notes.push(`- ${name} was deleted on the hub: removed ${f}`);
    } else {
      state[name] = before[name] ?? 1;
      if (pulled[name] !== undefined) hashes[name] = pulled[name];
      notes.push(`! ${name} was deleted on the hub: kept ${f}, which has local edits; push skips it`);
    }
  }
  for (const doc of docs) {
    const f = fileOf(dir, doc.name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, doc.text ?? "");
    state[doc.name] = doc.revision;
    hashes[doc.name] = sha(doc.text ?? "");
  }
  writeState(dir, state);
  fs.writeFileSync(path.join(dir, PULLED), JSON.stringify(hashes, null, 2) + "\n");
  say(d, io, { dir, docs: state }, [c.green(`✓ pulled ${docs.length} doc(s) into ${dir}`), ...notes]);
}

export async function instructionsPush(d: SdkDeps, io: Io, ws: string, dirFlag?: string, del?: string): Promise<void> {
  const dir = dirFlag ? path.resolve(dirFlag) : defaultDir(ws);
  const state = readState(dir);
  const lines: string[] = [];
  const result: Record<string, unknown> = {};
  if (del) {
    const name = del.toLowerCase();
    if (state[name] === undefined) throw new CliError("invalid", `no recorded revision for "${name}": pull first`, { exitCode: 2 });
    const r = await d.client.workspaces.instructionsDelete({ path: { id: ws, name }, query: { basedOnRevision: state[name]! } });
    delete state[name];
    writeState(dir, state);
    lines.push(c.green(`✓ deleted ${name} (revision ${r.revision})`));
    result[name] = "deleted";
  } else {
    if (!fs.existsSync(dir)) throw new CliError("not_found", `no directory ${dir}: run pull or pass --dir`);
    const pulled = readPulled(dir);
    for (const [name, text] of localDocs(dir, lines)) {
      try {
        const r = await d.client.workspaces.instructionsPut({ path: { id: ws, name }, body: { text, basedOnRevision: state[name] ?? 0 } });
        state[name] = r.revision;
        pulled[name] = sha(text);
        result[name] = r.revision;
        lines.push(c.green(`✓ ${name} pushed (revision ${r.revision})`));
      } catch (e) {
        if (!(e instanceof V1ClientError) || e.code !== "conflict") throw e;
        const hub = await d.client.workspaces.instructionsGet({ path: { id: ws, name } });
        result[name] = "conflict";
        if (hub.deleted) {
          lines.push(`! ${name} skipped: it was deleted on the hub. Remove ${fileOf(dir, name)} to accept that.`);
          continue;
        }
        lines.push(
          `! ${name} skipped: the hub moved to revision ${hub.revision} (yours is based on ${state[name] ?? 0}). hub (-) vs local (+):`,
          shortDiff(hub.text, text),
        );
      }
    }
    writeState(dir, state);
    fs.writeFileSync(path.join(dir, PULLED), JSON.stringify(pulled, null, 2) + "\n");
    const m = await mirrorSource(d, ws);
    if (m) lines.push(`✓ instructionsSource set to ${m}`);
  }
  say(d, io, result, lines);
}

export async function instructionsSeed(d: SdkDeps, io: Io, ws: string, from?: string): Promise<void> {
  const root = path.resolve(from ?? process.cwd());
  const src = new Map<string, string>();
  const agents = path.join(root, "AGENTS.md");
  const lines: string[] = [];
  const read = (f: string) => {
    if (isLink(f)) {
      lines.push(`! ${f} skipped: symlinks are not uploaded`);
      return undefined;
    }
    return fs.readFileSync(f, "utf8");
  };
  if (fs.existsSync(agents)) {
    const t = read(agents);
    if (t !== undefined) src.set("instructions", t);
  }
  const sd = path.join(root, "packages", "agents", "standards");
  if (fs.existsSync(sd))
    for (const f of fs.readdirSync(sd).sort())
      if (f.endsWith(".md") && f.toLowerCase() !== "rules.md") {
        // Same order as the standards loader: the project's copy wins over the shipped one.
        const own = path.join(root, ".pi", "standards", f);
        const t = read(isLink(own) || fs.existsSync(own) ? own : path.join(sd, f));
        if (t !== undefined) src.set(f.slice(0, -3).toLowerCase(), t);
      }
  if (!src.size) throw new UsageError(`nothing to seed under ${root} (AGENTS.md, packages/agents/standards/*.md)`);
  const m = await d.client.workspaces.instructionsList({ path: { id: ws } });
  const existing = new Set([
    ...(m.instructions && !m.instructions.deleted ? ["instructions"] : []),
    ...m.standards.filter((s) => !s.deleted).map((s) => s.name),
  ]);
  const result: Record<string, string> = {};
  for (const [name, text] of src) {
    if (existing.has(name)) {
      result[name] = "skipped";
      lines.push(`- ${name}: already on the hub, skipped`);
      continue;
    }
    if (name !== "instructions" && !NAME_RE.test(name)) {
      result[name] = "invalid";
      lines.push(`! ${name}: not a valid name, skipped`);
      continue;
    }
    try {
      await d.client.workspaces.instructionsPut({ path: { id: ws, name }, body: { text, basedOnRevision: 0 } });
    } catch (e) {
      if (!(e instanceof V1ClientError) || e.code !== "conflict") throw e;
      result[name] = "skipped";
      lines.push(`- ${name}: skipped (exists on hub)`);
      continue;
    }
    result[name] = "seeded";
    lines.push(c.green(`✓ ${name} seeded`));
  }
  const mirrored = await mirrorSource(d, ws);
  if (mirrored) lines.push(`✓ instructionsSource set to ${mirrored}`);
  say(d, io, result, lines);
}
