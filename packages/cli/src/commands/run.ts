/**
 * `wolfpack run <name> [-- args]` and `wolfpack run --list` (07 §5): the workspace commands in `<root>/.wolfpack/commands.yaml`.
 *
 * Trust is per device: the sha256 of the file is stored per absolute path in `$XDG_STATE_HOME/wolfpack/trust.json`.
 * An owner on a terminal approves the file (the entries are shown) or passes -y; a changed file asks again.
 * A wolf (a tool process inside a wolf, `WOLFPACK_AGENT_RUN=1`) never prompts: an unapproved file raises a gate
 * and exits 7 (`gate_required`). Entries run as an argv, never through a shell.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { CliError } from "../cli/errors.js";
import { ensurePrivateDir, writeFileAtomic } from "../cli/fs-safe.js";

export interface RunDeps {
  cwd: string;
  env: NodeJS.ProcessEnv;
  home: string;
  /** Expected owner of the commands file; defaults to the current uid. Injected in tests. */
  uid?: number;
  tty: boolean;
  out: (line: string) => void;
  confirm: (question: string) => Promise<boolean>;
  /** Runs the child with inherited stdio; resolves to its exit code. */
  spawn: (argv: string[], o: { cwd: string; env: NodeJS.ProcessEnv }) => Promise<number>;
  /** Wolf side, file not approved: tell the owner. */
  gate: (info: { file: string; hash: string; names: string[] }) => Promise<void>;
  /** Identity of the repository a file belongs to (its resolved git common dir); undefined when unknown. Injected in tests. */
  repoId?: (file: string) => string | undefined;
}

interface Entry {
  run: string | string[];
  description?: string;
  cwd?: string;
}

/** Schema: `{commands: {<name>: {run: string | string[], description?, cwd?}}}`. Throws a message naming the first problem. */
function parseCommands(text: string): Record<string, Entry> {
  const doc = parseYaml(text) as { commands?: unknown } | null;
  const cmds = doc?.commands;
  if (!cmds || typeof cmds !== "object" || Array.isArray(cmds)) throw new Error("missing `commands:` map");
  const out: Record<string, Entry> = {};
  for (const [name, raw] of Object.entries(cmds)) {
    const e = raw as Partial<Entry> | null;
    const run = e?.run;
    const okRun = (typeof run === "string" && run.trim() !== "") || (Array.isArray(run) && run.length > 0 && run.every((x) => typeof x === "string"));
    if (!okRun) throw new Error(`${name}: run must be a string or a non-empty list of strings`);
    if (e!.description !== undefined && typeof e!.description !== "string") throw new Error(`${name}: description must be a string`);
    if (e!.cwd !== undefined && typeof e!.cwd !== "string") throw new Error(`${name}: cwd must be a string`);
    out[name] = { run: run as string | string[], description: e!.description, cwd: e!.cwd };
  }
  return out;
}

const COMMANDS_FILE = path.join(".wolfpack", "commands.yaml");

/**
 * The commands file for `cwd`: inside a git repo (the first `.git` walking up from cwd, wherever the repo lives), the first
 * `.wolfpack/commands.yaml` from cwd up to the repo root; with no repo, only cwd itself, so nothing above HOME is ever
 * used then. The file must be owned by `uid`.
 */
function findCommandsFile(cwd: string, home: string, uid: number | undefined = process.getuid?.()): string | undefined {
  const start = path.resolve(cwd);
  void home; // kept for callers; with no repo only cwd counts, which cannot reach above HOME
  let root: string | undefined;
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, ".git"))) {
      root = dir;
      break;
    }
    if (dir === path.dirname(dir)) break;
  }
  const top = root ?? start;
  for (let dir = start; ; dir = path.dirname(dir)) {
    const f = path.join(dir, COMMANDS_FILE);
    const st = statSync(f, { throwIfNoEntry: false });
    if (st) {
      if (uid !== undefined && process.platform !== "win32" && st.uid !== uid)
        throw new CliError("failed", `${f} is not owned by the current user; refusing to use it`);
      return f;
    }
    if (dir === top || dir === path.dirname(dir)) return undefined;
  }
}

const trustFile = (d: RunDeps): string => path.join(d.env.XDG_STATE_HOME || path.join(d.home, ".local", "state"), "wolfpack", "trust.json");

function readTrust(file: string): Record<string, string> {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new CliError("failed", `cannot read ${file}: ${(e as Error).message}`);
  }
  try {
    const v = JSON.parse(text) as { approved?: Record<string, string> };
    return v.approved ?? {};
  } catch {
    throw new CliError(
      "failed",
      `${file} is not valid JSON; fix or delete it (the command fails until you repair the file or delete it; deleting it asks for approval again)`,
    );
  }
}

function storeTrust(file: string, key: string, hash: string): void {
  const approved = { ...readTrust(file), [key]: hash };
  ensurePrivateDir(path.dirname(file));
  writeFileAtomic(file, JSON.stringify({ approved }, null, 2) + "\n");
}

/** The resolved `git rev-parse --git-common-dir` of the directory holding `file`; undefined outside a repo. */
function gitCommonDir(file: string): string | undefined {
  try {
    const dir = path.dirname(file);
    const out = execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out ? realpathSync(path.resolve(dir, out)) : undefined;
  } catch {
    return undefined;
  }
}

export async function realRunDeps(): Promise<RunDeps> {
  const { spawn } = await import("node:child_process");
  const os = await import("node:os");
  const { prompt } = await import("../core/prompts.js");
  return {
    cwd: process.cwd(),
    env: process.env,
    home: os.homedir(),
    tty: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    out: (s) => console.log(s),
    confirm: async (q) => /^y(es)?$/i.test(await prompt(`${q}Approve? (y/N)`)),
    spawn: (argv, o) =>
      new Promise<number>((resolve, reject) => {
        const child = spawn(argv[0]!, argv.slice(1), { cwd: o.cwd, env: o.env, stdio: "inherit", shell: false });
        child.on("error", (e) => reject(new CliError("failed", `cannot start ${argv[0]}: ${e.message}`)));
        child.on("close", (code, signal) => resolve(code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1)));
      }),
    // No generic approval-card route exists on the hub yet (approvals cover graduate, archive and reassign only),
    // so a wolf tells the owner what to run.
    gate: async (info) => {
      console.error(`gate: ${info.file} (sha256 ${info.hash.slice(0, 12)}) is not approved on this device.`);
      console.error(`gate: the owner approves it once with: wolfpack run <name> (entries: ${info.names.join(", ")})`);
    },
  };
}

/**
 * Trust follows content: a file passes when another trusted entry has the same hash and belongs to the same repository
 * (same git common dir), so a new worktree of an approved repo is not gated again. Computed, never stored: revoking the
 * original revokes the copies.
 */
function trustedByContent(d: RunDeps, tf: string, file: string, hash: string): boolean {
  const cache = new Map<string, string | undefined>();
  const idOf = (f: string): string | undefined => {
    if (!cache.has(f)) cache.set(f, (d.repoId ?? gitCommonDir)(f));
    return cache.get(f);
  };
  const mine = idOf(file);
  if (!mine) return false;
  return Object.entries(readTrust(tf)).some(([f, h]) => h === hash && f !== file && existsSync(f) && idOf(f) === mine);
}

const argvOf = (e: Entry): string[] => (typeof e.run === "string" ? e.run.trim().split(/\s+/) : [...e.run]);

export async function runCmd(d: RunDeps, o: { name?: string; list?: boolean; args: string[]; json: boolean; yes: boolean }): Promise<number> {
  const file = findCommandsFile(d.cwd, d.home, d.uid);
  if (!file) throw new CliError("not_found", `no ${COMMANDS_FILE} found from ${d.cwd} up to the repo root (or HOME)`);
  const text = readFileSync(file, "utf8");
  let entries: Record<string, Entry>;
  try {
    entries = parseCommands(text);
  } catch (e) {
    throw new CliError("failed", `${file} is not a valid commands file: ${e instanceof Error ? e.message : String(e)}`);
  }
  const names = Object.keys(entries);

  if (o.list) {
    if (o.json) d.out(JSON.stringify(names.map((name) => ({ name, description: entries[name]!.description ?? "" }))));
    else for (const n of names) d.out(`${n.padEnd(14)} ${entries[n]!.description ?? ""}`.trimEnd());
    return 0;
  }

  const entry = o.name ? entries[o.name] : undefined;
  if (!o.name || !entry) {
    throw new CliError(
      o.name ? "not_found" : "usage",
      o.name ? `no entry "${o.name}" in ${file} (wolfpack run --list)` : "usage: wolfpack run <name> [-- args] | wolfpack run --list",
    );
  }

  const hash = createHash("sha256").update(text).digest("hex");
  const tf = trustFile(d);
  if (readTrust(tf)[file] !== hash && !trustedByContent(d, tf, file, hash)) {
    const inWolf = d.env.WOLFPACK_AGENT_RUN === "1";
    if (inWolf) {
      await d.gate({ file, hash, names });
      throw new CliError(
        "gate_required",
        `${file} is not approved on this device; the owner must approve it (wolfpack run --list, then run an entry once as the owner)`,
      );
    }
    if (!o.yes) {
      if (o.json || !d.tty) throw new CliError("usage", `${file} is not approved on this device; pass -y to approve it`);
      const shown = names.map((n) => `  ${n}: ${argvOf(entries[n]!).join(" ")}${entries[n]!.cwd ? ` (cwd: ${entries[n]!.cwd})` : ""}`).join("\n");
      if (!(await d.confirm(`Approve ${file}? It can run these commands:\n${shown}\n`))) throw new CliError("failed", "not approved");
    }
    storeTrust(tf, file, hash);
  }

  const root = path.dirname(path.dirname(file));
  const cwd = entry.cwd ? path.resolve(root, entry.cwd) : root;
  if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new CliError("failed", `cwd ${cwd} for "${o.name}" is not a directory`);
  return d.spawn([...argvOf(entry), ...o.args], { cwd, env: d.env });
}
