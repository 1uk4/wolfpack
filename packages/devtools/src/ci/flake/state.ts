/**
 * What the separate `ci flake` commands share: one directory per flake id under <home>/runs/ (state.json, setup.log, worktree),
 * and one lock over all of them, held only while a command reads and records runs.
 */
import { linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../../errors.js";
import { EXIT } from "../exit.js";

/** A process is named by pid and start time, so a reused pid is not taken for it. */
export interface Holder {
  pid: number;
  pidStart: string;
}

export interface RunState extends Holder {
  version: 1;
  id: string;
  file: string;
  name: string;
  worktree: string;
  branch: string;
  base: string;
  /** The branch `base` tracks, when it is a remote-tracking ref: the only one a fix's PR may go into. */
  baseBranch?: string | undefined;
  baseSha: string;
  createdAt: string;
  deadline: string;
  /** "starting" while `start` sets up, in the process `pid`. */
  status: "starting" | "ready";
  /** Extra environment this flake's test needs. */
  env: Record<string, string>;
  /** How long the whole test file took in the CI run of the newest sighting. */
  fileMs?: number | undefined;
  /** `from` is the proven head. */
  collected?: { branch: string; sha: string; from: string } | undefined;
  /** These are set by `finish`. */
  finished?: string;
  outcome?: "fixed" | "failed" | "parked";
  /** The tree whose removal loses nothing: proven and pushed, or saved in `patch`. */
  saved?: string | undefined;
  pr?: string | undefined;
  patch?: string | undefined;
  /** The branch's commit when it was checked or saved; a rerun deletes no other. */
  head?: string | undefined;
  /** A git bundle of the given-up branch's commits beyond the base. */
  commits?: string | undefined;
}

export type ProcessStart = (pid: number) => string | undefined;
export type Git = (args: string[], env?: Record<string, string>) => string;

export const runDir = (home: string, id: string): string => join(home, "runs", id);

const alive = (holder: Holder, processStart: ProcessStart): boolean => processStart(holder.pid) === holder.pidStart;

/** Active: not finished, before its deadline, and if still setting up, its `start` process is alive. */
export function isActive(run: RunState, now: Date, processStart: ProcessStart): boolean {
  if (run.finished || now.getTime() >= Date.parse(run.deadline)) return false;
  return run.status === "ready" || alive(run, processStart);
}

const read = (file: string): string | undefined => {
  try {
    return readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
};

export function writeRun(home: string, run: RunState): void {
  const dir = runDir(home, run.id);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `state.json.${process.pid}`);
  writeFileSync(tmp, `${JSON.stringify(run, null, 2)}\n`);
  renameSync(tmp, join(dir, "state.json"));
}

/** Every run directory; `run` is undefined when it has no readable state.json. */
export function listRuns(home: string): { id: string; dir: string; run: RunState | undefined }[] {
  let ids: string[];
  try {
    ids = readdirSync(join(home, "runs"));
  } catch {
    return [];
  }
  return ids.map((id) => {
    const dir = runDir(home, id);
    let run: RunState | undefined;
    try {
      run = JSON.parse(read(join(dir, "state.json")) ?? "") as RunState;
    } catch {
      run = undefined;
    }
    return { id, dir, run };
  });
}

/** Creates the lock with its content in one step (link), so it is never seen empty. */
function take(lock: string, text: string): boolean {
  const tmp = `${lock}.${process.pid}`;
  writeFileSync(tmp, text);
  try {
    linkSync(tmp, lock);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    return false;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Removes a dead holder's lock: moved aside first, and put back if another process replaced it meanwhile. */
function breakDead(lock: string, seen: string): void {
  const away = `${lock}.stale-${process.pid}`;
  try {
    renameSync(lock, away);
  } catch {
    return;
  }
  const moved = read(away);
  if (moved !== undefined && moved !== seen) take(lock, moved);
  rmSync(away, { force: true });
}

/** Runs `fn` holding the lock of all flake runs; exits busy when a live process holds it. */
export function withLock<T>(home: string, self: Holder, processStart: ProcessStart, fn: () => T): T {
  mkdirSync(home, { recursive: true });
  const lock = join(home, "lock");
  const text = JSON.stringify({ pid: self.pid, pidStart: self.pidStart });
  for (let tries = 0; !take(lock, text); tries++) {
    const seen = read(lock);
    if (seen === undefined) continue;
    let holder: Holder | undefined;
    try {
      holder = JSON.parse(seen) as Holder;
    } catch {
      holder = undefined;
    }
    if (tries >= 3 || (holder && alive(holder, processStart))) throw new CliError("busy", `another ci flake command holds ${lock}`, { exitCode: EXIT.busy });
    breakDead(lock, seen);
  }
  try {
    return fn();
  } finally {
    if (read(lock) === text) rmSync(lock, { force: true });
  }
}

/** The tree hash of the worktree as it is now, untracked (not ignored) files included; its index is left alone. */
export function contentHash(git: Git, worktree: string): string {
  const dir = mkdtempSync(join(tmpdir(), "flake-index-"));
  try {
    const at = (args: string[]): string => git(["-C", worktree, ...args], { GIT_INDEX_FILE: join(dir, "index") });
    at(["read-tree", "HEAD"]);
    at(["add", "-A"]);
    return at(["write-tree"]).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
