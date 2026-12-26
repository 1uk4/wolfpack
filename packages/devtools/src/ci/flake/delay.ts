/**
 * A timer inserted before one line of a run's worktree, and its removal. Journal and backup are written to the run
 * directory before the file is touched, so any later command can put it back after a kill.
 * The inserted line also appends to a marker in the run directory, so a run can show that the delay ran.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { CliError } from "../../errors.js";
import { EXIT } from "../exit.js";
import type { Holder, ProcessStart } from "./state.js";

export interface Delay {
  file: string;
  /** The line the timer goes before, indentation aside. */
  before: string;
  ms: number;
  /** How the inserted line waits, decided from where it goes; an `await` when a record does not say. */
  wait?: Wait;
}

/** An awaited timer, or a wait that blocks the thread where `await` would not compile. */
export type Wait = "await" | "block";

interface Journal {
  file: string;
  before: string;
  after: string;
  /** The package to rebuild, when the file is compiled into its dist. */
  pkg?: string | undefined;
}

export interface DelayPlan extends Journal {
  original: Buffer;
  edited: Buffer;
}

/** Builds a package (repo-relative directory) after its source changed; throws when the build does. */
export type Rebuild = (pkg: string) => Promise<void>;

const hash = (data: Buffer): string => createHash("sha256").update(data).digest("hex");
const usage = (message: string): CliError => new CliError("usage", message, { exitCode: EXIT.usage });

/** The regular file at a repo-relative path, reached through no symlink. */
function inside(worktree: string, file: string): string {
  const root = realpathSync(worktree);
  const path = resolve(root, file);
  const rel = relative(root, path);
  const parts = rel.split(sep);
  if (!rel || parts[0] === ".." || isAbsolute(rel) || parts.includes(".git") || parts.includes("node_modules"))
    throw usage(`not a file of the worktree: ${file}`);
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    throw usage(`no such file in the worktree: ${file}`);
  }
  if (real !== path || !lstatSync(path).isFile()) throw usage(`refusing a symlink or non-file: ${file}`);
  return path;
}

/** The package whose dist is built from this file, when there is one. */
function compiledPackage(root: string, path: string): string | undefined {
  for (let dir = dirname(path); dir.startsWith(root); dir = dirname(dir)) {
    const manifest = join(dir, "package.json");
    if (!existsSync(manifest)) continue;
    const { scripts } = JSON.parse(readFileSync(manifest, "utf8")) as { scripts?: { build?: string } };
    const source = relative(dir, path).startsWith(`src${sep}`) && !/\.test\.[cm]?[jt]sx?$/.test(path);
    return scripts?.build && source && existsSync(join(dir, "dist")) ? relative(root, dir) || "." : undefined;
  }
  return undefined;
}

/** Whether a .js file is CommonJS: the nearest package.json does not say "type": "module". */
function commonJsPackage(root: string, path: string): boolean {
  for (let dir = dirname(path); dir.startsWith(root); dir = dirname(dir)) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) return (JSON.parse(readFileSync(manifest, "utf8")) as { type?: string }).type !== "module";
  }
  return true;
}

/** How a statement inserted at `position` can wait: the nearest function around it decides, else the module's kind. */
async function waitAt(root: string, path: string, text: string, position: number): Promise<Wait> {
  const ts = (await import("typescript")).default;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  let wait: Wait = /\.c[jt]s$/.test(path) || (path.endsWith(".js") && commonJsPackage(root, path)) ? "block" : "await";
  const visit = (node: import("typescript").Node): void => {
    if (position <= node.getStart() || position >= node.end) return void (node === source && ts.forEachChild(node, visit));
    if (ts.isClassStaticBlockDeclaration(node)) wait = "block";
    else if (ts.isFunctionLike(node) && "body" in node && node.body) {
      const body = node.body as import("typescript").Node;
      if (ts.isBlock(body) && position > body.getStart() && position < body.end)
        wait = ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Async ? "await" : "block";
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return wait;
}

/** Where the inserted line of the run in `dir` leaves its mark. */
export const markerFile = (dir: string): string => join(dir, "delay.hit");

/** One line, the same in ES modules and CommonJS: mark, then wait. */
function statement(wait: Wait, ms: number, marker: string): string {
  const mark = `globalThis.process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(marker)}, ".");`;
  return wait === "await"
    ? `${mark} await (await import("node:timers/promises")).setTimeout(${ms});`
    : `${mark} Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${ms});`;
}

export async function planDelay(worktree: string, delay: Delay, marker: string): Promise<DelayPlan & { wait: Wait }> {
  const path = inside(worktree, delay.file);
  const original = readFileSync(path);
  const lines = original.toString("utf8").split("\n");
  const wanted = delay.before.trim();
  const at = lines.flatMap((line, i) => (wanted && line.trim() === wanted ? [i] : []));
  const [index, ...more] = at;
  if (index === undefined || more.length) throw usage(`--before must match exactly one line of ${delay.file}; it matches ${at.length}`);
  const line = lines[index]!;
  const indent = /^\s*/.exec(line)![0];
  const root = realpathSync(worktree);
  const position = lines.slice(0, index).join("\n").length + (index ? 1 : 0) + indent.length;
  const wait = await waitAt(root, path, original.toString("utf8"), position);
  const timer = `${indent}${statement(wait, delay.ms, marker)}${line.endsWith("\r") ? "\r" : ""}`;
  const edited = Buffer.from([...lines.slice(0, index), timer, ...lines.slice(index)].join("\n"));
  // Byte for byte: a file that is not UTF-8 would not survive the round trip.
  if (!Buffer.from(original.toString("utf8")).equals(original)) throw usage(`not a UTF-8 text file: ${delay.file}`);
  return { wait, file: relative(root, path), before: hash(original), after: hash(edited), pkg: compiledPackage(root, path), original, edited };
}

const journalFile = (dir: string): string => join(dir, "delay.json");
const backupFile = (dir: string): string => join(dir, "delay.bak");

export async function insertDelay(dir: string, worktree: string, plan: DelayPlan, rebuild: Rebuild): Promise<void> {
  const { file, before, after, pkg } = plan;
  writeFileSync(backupFile(dir), plan.original);
  writeFileSync(`${journalFile(dir)}.tmp`, JSON.stringify({ file, before, after, pkg }));
  renameSync(`${journalFile(dir)}.tmp`, journalFile(dir));
  writeFileSync(inside(worktree, file), plan.edited);
  if (pkg) await rebuild(pkg);
}

/** Puts back what a journal in `dir` says was edited, and rebuilds; without a journal there is nothing to do. */
export async function restoreDelay(dir: string, worktree: string, rebuild: Rebuild, warn: (text: string) => void): Promise<void> {
  if (!existsSync(journalFile(dir))) return;
  const { file, before, after, pkg } = JSON.parse(readFileSync(journalFile(dir), "utf8")) as Journal;
  if (existsSync(worktree)) {
    const original = readFileSync(backupFile(dir));
    if (hash(original) !== before) throw new CliError("error", `the backup of ${file} is damaged: ${backupFile(dir)}`, { exitCode: EXIT.error });
    const path = inside(worktree, file);
    const found = readFileSync(path);
    if (![before, after].includes(hash(found))) {
      writeFileSync(join(dir, "delay.found"), found);
      warn(`${file} was changed while delayed; restored it, the changed text is in ${join(dir, "delay.found")}`);
    }
    writeFileSync(path, original);
    if (hash(readFileSync(path)) !== before) throw new CliError("error", `could not restore ${file}`, { exitCode: EXIT.error });
    if (pkg) await rebuild(pkg);
  }
  rmSync(markerFile(dir), { force: true });
  rmSync(journalFile(dir), { force: true });
  rmSync(backupFile(dir), { force: true });
}

const holderFile = (dir: string): string => join(dir, "measuring.json");

/** Whether a live process is measuring in this run right now. */
export function isMeasuring(dir: string, processStart: ProcessStart): boolean {
  try {
    const holder = JSON.parse(readFileSync(holderFile(dir), "utf8")) as Holder;
    return processStart(holder.pid) === holder.pidStart;
  } catch {
    return false;
  }
}

/** Marks this run as being measured by `self` until the returned function is called. Call under the flake lock. */
export function claimRun(dir: string, self: Holder, processStart: ProcessStart): () => void {
  if (isMeasuring(dir, processStart)) throw new CliError("busy", `another ci flake command is measuring in ${dir}`, { exitCode: EXIT.busy });
  writeFileSync(holderFile(dir), JSON.stringify({ pid: self.pid, pidStart: self.pidStart }));
  return () => rmSync(holderFile(dir), { force: true });
}
