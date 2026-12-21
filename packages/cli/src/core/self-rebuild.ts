/**
 * Self-healing CLI build. A checkout's `dist` goes stale when the branch moves; the bin compares the stamp written at
 * build time with the current git tree hash of `packages/` and rebuilds (turbo, cached) under a lock when they differ.
 * Only runs from a git checkout of the repo, never from an installed copy. Failure never blocks: warn, keep the old build.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const STAMP_FILE = "build-stamp.json";
const TREE_PATH = "packages";

export interface BuildStamp { tree: string; dirty: boolean }

/** Stale when the tree changed, or the working-tree dirtiness flipped (committing or editing after a build). Missing stamp is stale. */
export function isStale(stamp: BuildStamp | undefined, current: BuildStamp): boolean {
  if (!stamp) return true;
  return stamp.tree !== current.tree || stamp.dirty !== current.dirty;
}

export type Decision = "fresh" | "skip" | "rebuild";

/** `skip`: not a git checkout, escape hatch set, or the current state is unknown. */
export function decide(o: { env: NodeJS.ProcessEnv; current: BuildStamp | undefined; stamp: BuildStamp | undefined }): Decision {
  if (o.env.WOLFPACK_NO_SELF_REBUILD === "1" || !o.current) return "skip";
  return isStale(o.stamp, o.current) ? "rebuild" : "fresh";
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

/** Tree hash + dirty flag of `packages/` for the checkout containing `pkgDir`, or undefined when it is not the repo's `packages/cli`. */
export function readCurrent(pkgDir: string): { root: string; stamp: BuildStamp } | undefined {
  try {
    const root = git(pkgDir, ["rev-parse", "--show-toplevel"]);
    if (path.relative(root, pkgDir).split(path.sep).join("/") !== "packages/cli") return undefined;
    const tree = git(root, ["rev-parse", `HEAD:${TREE_PATH}`]);
    const dirty = git(root, ["status", "--porcelain", "--", TREE_PATH]) !== "";
    return { root, stamp: { tree, dirty } };
  } catch {
    return undefined;
  }
}

/** Called by the build: records what the fresh dist was built from. */
export function writeStamp(pkgDir: string): void {
  const cur = readCurrent(pkgDir);
  if (cur) writeFileSync(path.join(pkgDir, "dist", STAMP_FILE), JSON.stringify(cur.stamp) + "\n");
}

function readStamp(pkgDir: string): BuildStamp | undefined {
  try { return JSON.parse(readFileSync(path.join(pkgDir, "dist", STAMP_FILE), "utf8")) as BuildStamp; } catch { return undefined; }
}

const sleep = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/** Rebuilds when stale and re-execs; returns normally when the caller should continue with this build. */
export function ensureFresh(argv: string[], env: NodeJS.ProcessEnv = process.env): void {
  const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  if (env.WOLFPACK_NO_SELF_REBUILD === "1" || pkgDir.includes(`${path.sep}node_modules${path.sep}`)) return;
  const cur = readCurrent(pkgDir);
  if (decide({ env, current: cur?.stamp, stamp: readStamp(pkgDir) }) !== "rebuild" || !cur) return;

  const lock = path.join(pkgDir, ".rebuild.lock");
  let mine = false;
  try {
    try {
      mkdirSync(lock);
      mine = true;
    } catch {
      // Another invocation is rebuilding: wait for it (a lock older than 10 minutes is dead), then use its result.
      for (let i = 0; i < 600 && existsSync(lock); i++) {
        if (Date.now() - statSync(lock).mtimeMs > 600_000) { rmSync(lock, { recursive: true, force: true }); break; }
        sleep(500);
      }
    }
    if (mine) {
      process.stderr.write("wolfpack: CLI build is stale for this checkout; rebuilding (set WOLFPACK_NO_SELF_REBUILD=1 to skip)\n");
      const r = spawnSync(process.execPath, ["scripts/turbo.mjs", "run", "build", "--filter=@wolfpack/cli"], { cwd: cur.root, stdio: ["ignore", "ignore", "inherit"] });
      if (r.status !== 0) { process.stderr.write("wolfpack: rebuild failed; continuing with the old build\n"); return; }
      writeStamp(pkgDir); // a turbo cache hit restores an older stamp, so record the state here too
    }
  } catch {
    process.stderr.write("wolfpack: rebuild failed; continuing with the old build\n");
    return;
  } finally {
    if (mine) rmSync(lock, { recursive: true, force: true });
  }
  const bin = path.join(pkgDir, "dist", "bin", "wolfpack.js");
  const r = spawnSync(process.execPath, [bin, ...argv], { stdio: "inherit", env: { ...env, WOLFPACK_NO_SELF_REBUILD: "1" } });
  process.exit(r.status ?? 1);
}
