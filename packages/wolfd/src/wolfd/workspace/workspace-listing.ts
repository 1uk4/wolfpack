import { constants, realpathSync } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { isDeniedWorkspacePath } from "@wolfpack/protocol";
import type { WorkspaceListingResponse } from "@wolfpack/protocol";
import { workspace } from "../adapters/workspace.js";
import { HttpError } from "../http-error.js";
import { holdsServiceKeys, registeredRoot, type WorkspaceApiDeps } from "./workspace-api.js";

const LISTING_TTL_MS = 30_000;
const LISTING_IDLE_EVICT_MS = 10 * 60_000;
const LISTING_MAX_FILES = 50_000;
const LISTING_BUILD_TIMEOUT_MS = 10_000;
const LISTING_MAX_BYTES = 2 * 1024 * 1024;
const LOG_COMMITS = 2000;
const LOG_MAX_BUFFER = 32 * 1024 * 1024;
const STATUS_STAT_CAP = 500;
const BATCH = 16;
const CHUNK = 64 * 1024;

interface FileInfo {
  lines: number;
  testLines: number;
  lastChange?: number;
  binary?: boolean;
  link?: boolean;
}
interface Index {
  files: Map<string, FileInfo>;
  truncated: boolean;
  builtAt: number;
  usedAt: number;
  sig: string;
}

/** Per-server cache of whole-root indexes. `gen` counts invalidations per root so a build that raced one is not stored. */
export interface WorkspaceListingState {
  byRoot: Map<string, Index>;
  building: Map<string, Promise<Index>>;
  gen: Map<string, number>;
  maxFiles: number;
  listening: WeakSet<object>;
}
export const createWorkspaceListingState = (): WorkspaceListingState => ({
  byRoot: new Map(),
  building: new Map(),
  gen: new Map(),
  maxFiles: LISTING_MAX_FILES,
  listening: new WeakSet(),
});

const TEST_RE = /(^|\/)(__tests__|tests)\/|\.(test|spec)\./;

class Overflow extends Error {}

/** Run git with whatever is left of the deadline as its timeout. */
function git(cwd: string, args: string[], deadline: number, maxBuffer = 256 * 1024 * 1024): Promise<string> {
  const left = deadline - Date.now();
  if (left <= 0) return Promise.reject(new Error("deadline"));
  return workspace()
    .gitRaw(cwd, args, { maxBuffer, timeoutMs: left, quotePathOff: true })
    .then((r) => {
      if (r.code === 0) return r.stdout.toString("utf8");
      throw r.overflow ? new Overflow("git output over buffer") : new Error("git failed");
    });
}

/** Lines and binary flag, read in 64 KB chunks; never follows a link and skips anything that is not a regular file. */
async function countLines(abs: string): Promise<{ lines: number; binary: boolean; link: boolean; mtimeMs?: number }> {
  let ls;
  try {
    ls = await lstat(abs);
  } catch {
    return { lines: 0, binary: false, link: false };
  }
  if (!ls.isFile()) return { lines: 0, binary: false, link: true, mtimeMs: ls.mtimeMs };
  if (ls.size > LISTING_MAX_BYTES) return { lines: 0, binary: true, link: false, mtimeMs: ls.mtimeMs };
  let fh;
  try {
    fh = await open(abs, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return { lines: 0, binary: false, link: true, mtimeMs: ls.mtimeMs };
  }
  try {
    const buf = Buffer.alloc(CHUNK);
    let n = 0,
      lastByte = 10,
      total = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, CHUNK, total);
      if (bytesRead === 0) break;
      total += bytesRead;
      for (let i = 0; i < bytesRead; i++) {
        const c = buf[i]!;
        if (c === 0) return { lines: 0, binary: true, link: false, mtimeMs: ls.mtimeMs };
        if (c === 10) n++;
      }
      lastByte = buf[bytesRead - 1]!;
      if (total > LISTING_MAX_BYTES) return { lines: 0, binary: true, link: false, mtimeMs: ls.mtimeMs };
    }
    if (total > 0 && lastByte !== 10) n++;
    return { lines: n, binary: false, link: false, mtimeMs: ls.mtimeMs };
  } catch {
    return { lines: 0, binary: false, link: false, mtimeMs: ls.mtimeMs };
  } finally {
    await fh.close();
  }
}

/** False only when `root` is inside a repo whose top is elsewhere; true when it is the top of its own git checkout. A folder inside a parent repo it does not own must never be listed with git. */
async function ownsToplevel(root: string, deadline: number): Promise<boolean> {
  try {
    const top = (await git(root, ["rev-parse", "--show-toplevel"], deadline)).trim();
    return !!top && (await realpath(top)) === (await realpath(root));
  } catch {
    return true;
  } // not a git checkout at all: build() reports that as an error
}

/** HEAD plus the dirty set (count and newest mtime, statting at most 500 files). */
async function signature(root: string, deadline: number): Promise<string> {
  let head = "";
  try {
    head = (await git(root, ["rev-parse", "HEAD"], deadline)).trim();
  } catch {
    /* no commits yet */
  }
  let dirty = "";
  try {
    const out = await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], deadline);
    const names = out
      .split("\0")
      .filter(Boolean)
      .map((e) => e.slice(3));
    let max = 0;
    for (const n of names.slice(0, STATUS_STAT_CAP)) {
      try {
        max = Math.max(max, (await lstat(join(root, n))).mtimeMs);
      } catch {
        /* deleted */
      }
    }
    dirty = `${names.length}:${max}`;
  } catch {
    /* not fatal */
  }
  return `${head}|${dirty}`;
}

async function build(root: string, now: number, sig: string, deadline: number, maxFiles: number): Promise<Index> {
  let truncated = false;
  // One pass: `-t` tags tracked files "H" and untracked "?".
  let listed: string;
  try {
    listed = await git(root, ["ls-files", "-z", "-t", "--cached", "--others", "--exclude-standard"], deadline);
  } catch {
    throw new HttpError("invalid_request", "not a git worktree root");
  }
  const tracked = new Set<string>();
  let paths: string[] = [];
  for (const e of listed.split("\0")) {
    if (e.length < 3) continue;
    const p = e.slice(2);
    if (isDeniedWorkspacePath(p)) continue;
    if (e[0] !== "?") tracked.add(p);
    paths.push(p);
  }
  paths = [...new Set(paths)];
  if (paths.length > maxFiles) {
    paths = paths.slice(0, maxFiles);
    truncated = true;
  }

  // One log pass, newest first: the first sighting of a path is its last change.
  const last = new Map<string, number>();
  try {
    const log = await git(root, ["log", `-n${LOG_COMMITS}`, "--name-only", "--no-renames", "--first-parent", "--format=%x00%ct"], deadline, LOG_MAX_BUFFER);
    for (const chunk of log.split("\0")) {
      if (!chunk) continue;
      const [ct, ...names] = chunk.split("\n");
      const at = Number(ct) * 1000;
      if (!Number.isFinite(at)) continue;
      for (const f of names) if (f && !last.has(f)) last.set(f, at);
    }
  } catch (e) {
    if (e instanceof Overflow) console.warn(`workspace listing: git log output over ${LOG_MAX_BUFFER} bytes for ${root}; last-change times omitted`);
  }

  const files = new Map<string, FileInfo>();
  for (let i = 0; i < paths.length; i += BATCH) {
    if (Date.now() > deadline) {
      truncated = true;
      break;
    }
    await Promise.all(
      paths.slice(i, i + BATCH).map(async (p) => {
        const { lines, binary, link, mtimeMs } = await countLines(join(root, p));
        let lastChange = tracked.has(p) ? last.get(p) : undefined;
        if (lastChange === undefined && mtimeMs !== undefined) lastChange = Math.round(mtimeMs);
        const info: FileInfo = { lines, testLines: TEST_RE.test(p) ? lines : 0 };
        if (lastChange !== undefined) info.lastChange = lastChange;
        if (binary) info.binary = true;
        if (link) info.link = true;
        files.set(p, info);
      }),
    );
  }
  return { files, truncated, builtAt: now, usedAt: now, sig };
}

function invalidate(st: WorkspaceListingState, root: string): void {
  st.gen.set(root, (st.gen.get(root) ?? 0) + 1);
  st.byRoot.delete(root);
  st.building.delete(root);
}

function attach(deps: WorkspaceApiDeps): void {
  const b = deps.branches as undefined | { on?: (e: "update", fn: (root: string) => void) => unknown };
  const st = deps.state.listing;
  if (!b?.on || st.listening.has(b)) return;
  st.listening.add(b);
  b.on("update", (root: string) => {
    invalidate(st, root);
    try {
      invalidate(st, realpathSync(root));
    } catch {
      /* gone */
    }
  });
}

/** Drop indexes of roots no longer registered, and ones unused for 10 minutes. */
async function evict(deps: WorkspaceApiDeps, now: number): Promise<void> {
  const st = deps.state.listing;
  const live = new Set<string>();
  for (const r of deps.roots()) {
    try {
      live.add(await realpath(r));
    } catch {
      /* gone */
    }
  }
  for (const [k, v] of st.byRoot) if (!live.has(k) || now - v.usedAt > LISTING_IDLE_EVICT_MS) st.byRoot.delete(k);
}

async function indexFor(deps: WorkspaceApiDeps, root: string): Promise<Index> {
  attach(deps);
  const st = deps.state.listing;
  const now = (deps.now ?? Date.now)();
  await evict(deps, now);
  const hit = st.byRoot.get(root);
  if (hit && now - hit.builtAt < LISTING_TTL_MS) {
    hit.usedAt = now;
    return hit;
  }
  const pending = st.building.get(root);
  if (pending) return pending;
  const gen = st.gen.get(root) ?? 0;
  const p: Promise<Index> = (async () => {
    const deadline = Date.now() + LISTING_BUILD_TIMEOUT_MS;
    if (!(await ownsToplevel(root, deadline))) {
      const empty: Index = { files: new Map(), truncated: false, builtAt: now, usedAt: now, sig: "" };
      if ((st.gen.get(root) ?? 0) === gen) st.byRoot.set(root, empty);
      return empty;
    }
    const sig = await signature(root, deadline);
    // Older than the TTL but HEAD and the dirty set are unchanged: keep it, unless it was cut short.
    if (hit && !hit.truncated && hit.sig === sig) {
      hit.builtAt = now;
      hit.usedAt = now;
      return hit;
    }
    const idx = await build(root, now, sig, deadline, st.maxFiles);
    if ((st.gen.get(root) ?? 0) === gen) st.byRoot.set(root, idx);
    return idx;
  })().finally(() => {
    if (st.building.get(root) === p) st.building.delete(root);
  });
  st.building.set(root, p);
  return p;
}

export async function workspaceListing(deps: WorkspaceApiDeps, rootParam: string | null, dirParam: string | null): Promise<WorkspaceListingResponse> {
  const root = await registeredRoot(deps, rootParam);
  let dir = (dirParam ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (dir.includes("\0") || dir.startsWith("/") || dir.split("/").includes(".."))
    throw new HttpError("invalid_request", "dir must be relative, without .. segments");
  dir = dir
    .split("/")
    .filter((s) => s && s !== ".")
    .join("/");
  if (dir && (isDeniedWorkspacePath(dir) || isDeniedWorkspacePath(`${dir}/`)))
    throw new HttpError("forbidden", "path is not readable through the workspace API", undefined, { reason: "denied" });
  if (await holdsServiceKeys(deps, join(root, dir)))
    throw new HttpError("forbidden", "path is not readable through the workspace API", undefined, { reason: "denied" });
  const keys = deps.den ? await realpath(join(deps.den, "connections")).catch(() => undefined) : undefined;
  const idx = await indexFor(deps, root);
  const prefix = dir ? `${dir}/` : "";
  const dirs = new Map<string, { path: string; files: number; lines: number; testLines: number; lastChange?: number }>();
  const files: WorkspaceListingResponse["files"] = [];
  for (const [p, f] of idx.files) {
    if (!p.startsWith(prefix) || (keys && join(root, p).startsWith(keys + sep))) continue;
    const rest = p.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash < 0) {
      files.push({
        path: p,
        lines: f.lines,
        testLines: f.testLines,
        ...(f.lastChange !== undefined ? { lastChange: f.lastChange } : {}),
        ...(f.binary ? { binary: true } : {}),
        ...(f.link ? { link: true } : {}),
      });
      continue;
    }
    const dp = prefix + rest.slice(0, slash);
    let d = dirs.get(dp);
    if (!d) dirs.set(dp, (d = { path: dp, files: 0, lines: 0, testLines: 0 }));
    d.files++;
    d.lines += f.lines;
    d.testLines += f.testLines;
    if (f.lastChange !== undefined && (d.lastChange === undefined || f.lastChange > d.lastChange)) d.lastChange = f.lastChange;
  }
  const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : 1);
  return { dir, dirs: [...dirs.values()].sort(byPath), files: files.sort(byPath), ...(idx.truncated ? { truncated: true } : {}) };
}
