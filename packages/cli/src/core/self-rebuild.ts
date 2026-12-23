/**
 * Self-healing CLI build. A checkout's `dist` goes stale when the branch moves; the bin compares the stamp written at
 * build time with the current content hash of `packages/` (git tree hash, plus the diff against HEAD and the untracked
 * files with their mtimes when the tree is dirty) and rebuilds (turbo, cached) under a lock when they differ.
 * Only runs from a git checkout of the repo, never from an installed copy. Failure never blocks: warn, keep the old build.
 *
 * Known risk, accepted: the rebuild runs `tsc` into the live `dist`, so a CLI started during the rebuild can see a
 * half-written file. The lock only serialises rebuilds. A temp outDir swap is not trivial with turbo's cached outputs.
 *
 * Fast path: the stamp stores a cheap key (HEAD, the branch ref and the index mtime). When it is unchanged and the stamp
 * was clean, no git process runs. It catches branch moves, commits and staging, not unstaged edits on a clean build
 * (escape hatch: `git add -N <file>` or `git add` the edit; it changes the index).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:os";
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const STAMP_FILE = "build-stamp.json";
const FAILED_FILE = ".rebuild-failed";
const LOCK_FILE = ".rebuild.lock";
const TREE_PATH = "packages";
const LOCK_MAX_AGE_MS = 600_000;
const LOCK_WAIT_MS = 60_000;

interface BuildStamp {
  tree: string;
  content: string;
  dirty: boolean;
  key?: string;
}
type Run = (bin: string, argv: string[], env: NodeJS.ProcessEnv) => { status: number | null; signal: NodeJS.Signals | null };

export interface SelfRebuildOptions {
  argv: string[];
  env?: NodeJS.ProcessEnv;
  /** packages/cli of the checkout; defaults to the one this file lives in. */
  pkgDir?: string;
  /** Rebuilds the CLI from the repo root; returns the exit status. Defaults to the turbo build. */
  build?: (root: string) => number;
  /** Re-runs the rebuilt bin. */
  run?: Run;
  lockWaitMs?: number;
  warn?: (line: string) => void;
}

const sha = (...parts: string[]): string => createHash("sha256").update(parts.join("\0")).digest("hex");

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 256 * 1024 * 1024 });
}

function gitDirOf(root: string): string | undefined {
  try {
    const dot = path.join(root, ".git");
    if (statSync(dot).isDirectory()) return dot;
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dot, "utf8"));
    return m ? path.resolve(root, m[1]!.trim()) : undefined;
  } catch {
    return undefined;
  }
}

/** HEAD, the branch ref and the index mtime, read without spawning git; undefined when any is not a plain file (packed refs). */
function cheapKey(root: string): string | undefined {
  const gd = gitDirOf(root);
  if (!gd) return undefined;
  try {
    const head = readFileSync(path.join(gd, "HEAD"), "utf8").trim();
    let common = gd;
    try {
      common = path.resolve(gd, readFileSync(path.join(gd, "commondir"), "utf8").trim());
    } catch {
      /* not a linked worktree */
    }
    const ref = head.startsWith("ref: ") ? readFileSync(path.join(common, head.slice(5)), "utf8").trim() : "";
    return [head, ref, statSync(path.join(gd, "index")).mtimeMs].join("|");
  } catch {
    return undefined;
  }
}

function readCurrent(pkgDir: string): { root: string; stamp: BuildStamp } | undefined {
  try {
    const root = git(pkgDir, ["rev-parse", "--show-toplevel"]).trim();
    if (path.relative(root, pkgDir).split(path.sep).join("/") !== "packages/cli") return undefined;
    const tree = git(root, ["rev-parse", `HEAD:${TREE_PATH}`]).trim();
    const ignoreLock = `:(exclude)${TREE_PATH}/cli/${LOCK_FILE}`;
    const diff = git(root, ["diff", "--no-ext-diff", "HEAD", "--", TREE_PATH, ignoreLock]);
    const untracked = git(root, ["ls-files", "-o", "--exclude-standard", "-z", "--", TREE_PATH, ignoreLock])
      .split("\0")
      .filter(Boolean)
      .map((f) => `${f}@${statSync(path.join(root, f)).mtimeMs}`);
    const dirty = diff !== "" || untracked.length > 0;
    return { root, stamp: { tree, content: dirty ? sha(tree, diff, untracked.join("\n")) : tree, dirty, key: cheapKey(root) } };
  } catch {
    return undefined;
  }
}

function writeJsonAtomic(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value) + "\n");
  renameSync(tmp, file);
}

/** Called by the build: records what the fresh dist was built from. */
export function writeStamp(pkgDir: string): void {
  const cur = readCurrent(pkgDir);
  if (cur) writeJsonAtomic(path.join(pkgDir, "dist", STAMP_FILE), cur.stamp);
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

const sleep = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

function lockIsDead(lock: string): boolean {
  try {
    if (Date.now() - statSync(lock).mtimeMs > LOCK_MAX_AGE_MS) return true;
    const pid = Number(readFileSync(lock, "utf8"));
    if (!Number.isInteger(pid) || pid <= 0) return false; // being written
    try {
      process.kill(pid, 0);
      return false;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ESRCH";
    }
  } catch {
    return false;
  }
}

/** Takes the lock (a file holding our pid), reclaiming a dead holder's; false when still held after `waitMs`. */
function acquire(lock: string, waitMs: number): boolean {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx" });
      return true;
    } catch {
      /* held */
    }
    if (lockIsDead(lock)) {
      // rename is atomic: of several reclaimers only one moves the file; the others see ENOENT and retry the create.
      const grave = `${lock}.dead-${process.pid}`;
      try {
        renameSync(lock, grave);
        rmSync(grave, { force: true });
      } catch {
        /* someone else reclaimed it */
      }
      continue;
    }
    if (Date.now() >= deadline) return false;
    sleep(200);
  }
}

const turboBuild = (root: string): number =>
  spawnSync(process.execPath, ["scripts/turbo.mjs", "run", "build", "--filter=@wolfpack/cli"], { cwd: root, stdio: ["ignore", "ignore", "inherit"] }).status ??
  1;

const spawnRun: Run = (bin, argv, env) => spawnSync(process.execPath, [bin, ...argv], { stdio: "inherit", env });

/**
 * Rebuilds a stale checkout build and re-runs it. Returns `{ exit }` when the rebuilt CLI ran (the caller exits with that
 * code), or undefined when the caller should continue with this build (fresh, skipped, or the rebuild failed).
 */
export function ensureFresh(o: SelfRebuildOptions): { exit: number } | undefined {
  const env = o.env ?? process.env;
  const pkgDir = o.pkgDir ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const warn =
    o.warn ??
    ((l: string) => {
      process.stderr.write(`wolfpack: ${l}\n`);
    });
  if (env.WOLFPACK_NO_SELF_REBUILD === "1" || pkgDir.includes(`${path.sep}node_modules${path.sep}`)) return undefined;

  const dist = path.join(pkgDir, "dist");
  const stamp = readJson<BuildStamp>(path.join(dist, STAMP_FILE));
  if (stamp && !stamp.dirty && stamp.key !== undefined && stamp.key === cheapKey(path.resolve(pkgDir, "..", ".."))) return undefined;

  const cur = readCurrent(pkgDir);
  if (!cur) return undefined;
  if (stamp?.content === cur.stamp.content) {
    if (stamp.key !== cur.stamp.key) writeJsonAtomic(path.join(dist, STAMP_FILE), cur.stamp); // refresh the fast-path key
    return undefined;
  }
  const failedFile = path.join(dist, FAILED_FILE);
  const failed = readJson<{ content: string; warned?: boolean }>(failedFile);
  if (failed?.content === cur.stamp.content) {
    if (!failed.warned) {
      warn("CLI rebuild failed earlier for this checkout state; using the old build (edit the tree to retry)");
      try {
        writeJsonAtomic(failedFile, { ...failed, warned: true });
      } catch {
        /* dist missing */
      }
    }
    return undefined;
  }

  const rerun = (): { exit: number } => {
    const bin = path.join(dist, "bin", "wolfpack.js");
    const r = (o.run ?? spawnRun)(bin, o.argv, { ...env, WOLFPACK_NO_SELF_REBUILD: "1" });
    return { exit: r.status ?? (r.signal ? 128 + (constants.signals[r.signal] ?? 0) : 1) };
  };

  const lock = path.join(pkgDir, LOCK_FILE);
  if (!acquire(lock, o.lockWaitMs ?? LOCK_WAIT_MS)) {
    warn("another CLI rebuild is still running; using the old build");
    return undefined;
  }
  let built = false;
  try {
    // Another invocation may have rebuilt while we waited.
    if (readJson<BuildStamp>(path.join(dist, STAMP_FILE))?.content === cur.stamp.content) built = true;
    else {
      warn("CLI build is stale for this checkout; rebuilding (set WOLFPACK_NO_SELF_REBUILD=1 to skip)");
      let status = 1;
      try {
        status = (o.build ?? turboBuild)(cur.root);
      } catch {
        /* counts as failed */
      }
      if (status !== 0) {
        try {
          writeJsonAtomic(failedFile, { content: cur.stamp.content });
        } catch {
          /* dist missing */
        }
        warn("rebuild failed; continuing with the old build");
        return undefined;
      }
      rmSync(failedFile, { force: true });
      writeStamp(pkgDir); // a turbo cache hit restores an older stamp, so record the state here too
      built = true;
    }
  } finally {
    rmSync(lock, { force: true }); // released before the re-run: a long command must not stall waiters
  }
  return built ? rerun() : undefined;
}
