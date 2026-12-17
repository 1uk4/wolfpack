import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { open, stat } from "node:fs/promises";
import { join } from "node:path";
import { isDeniedWorkspacePath } from "@wolfpack/protocol";
import type { WorkspaceListingResponse } from "@wolfpack/protocol";
import { HttpError } from "./http-error.js";
import { registeredRoot, type WorkspaceApiDeps } from "./workspace-api.js";

export const LISTING_TTL_MS = 30_000;
export const LISTING_MAX_FILES = 50_000;
export const LISTING_BUILD_TIMEOUT_MS = 10_000;
export const LISTING_MAX_BYTES = 2 * 1024 * 1024;
const LOG_COMMITS = 2000;

interface FileInfo { lines: number; testLines: number; lastChange?: number; binary?: boolean }
interface Index { files: Map<string, FileInfo>; truncated: boolean; builtAt: number; sig: string }

/** Per-server cache of whole-root indexes. */
export interface WorkspaceListingState { byRoot: Map<string, Index>; building: Map<string, Promise<Index>>; listening: WeakSet<object> }
export const createWorkspaceListingState = (): WorkspaceListingState => ({ byRoot: new Map(), building: new Map(), listening: new WeakSet() });

const TEST_RE = /(^|\/)(__tests__|tests)\/|\.(test|spec)\./;

function git(cwd: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, maxBuffer: 256 * 1024 * 1024, timeout, encoding: "utf8" }, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

async function countLines(abs: string): Promise<{ lines: number; binary: boolean }> {
  let fh;
  try { fh = await open(abs, "r"); } catch { return { lines: 0, binary: false }; }
  try {
    const st = await fh.stat();
    if (!st.isFile()) return { lines: 0, binary: false };
    if (st.size > LISTING_MAX_BYTES) return { lines: 0, binary: true };
    const buf = Buffer.alloc(st.size);
    let got = 0;
    while (got < st.size) {
      const { bytesRead } = await fh.read(buf, got, st.size - got, got);
      if (bytesRead === 0) break;
      got += bytesRead;
    }
    const data = buf.subarray(0, got);
    if (data.subarray(0, 8000).includes(0)) return { lines: 0, binary: true };
    let n = 0;
    for (let i = 0; i < data.length; i++) if (data[i] === 10) n++;
    if (data.length > 0 && data[data.length - 1] !== 10) n++;
    return { lines: n, binary: false };
  } catch { return { lines: 0, binary: false }; } finally { await fh.close(); }
}

async function signature(root: string): Promise<string> {
  let head = "";
  try { head = (await git(root, ["rev-parse", "HEAD"], 5000)).trim(); } catch { /* no commits yet */ }
  let dirty = "";
  try {
    const out = await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], 8000);
    let max = 0;
    const names = out.split("\0").filter(Boolean).map((e) => e.slice(3)).slice(0, 2000);
    for (const n of names) { try { max = Math.max(max, (await stat(join(root, n))).mtimeMs); } catch { /* deleted */ } }
    dirty = `${names.length}:${max}`;
  } catch { /* not fatal */ }
  return `${head}|${dirty}`;
}

async function build(root: string, now: number, sig: string): Promise<Index> {
  const deadline = Date.now() + LISTING_BUILD_TIMEOUT_MS;
  let truncated = false;
  const listed = await git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], LISTING_BUILD_TIMEOUT_MS).catch((e) => {
    throw new HttpError("invalid_request", `not a git worktree root: ${(e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 200)}`);
  });
  const tracked = new Set((await git(root, ["ls-files", "-z"], LISTING_BUILD_TIMEOUT_MS)).split("\0").filter(Boolean));
  let paths = [...new Set(listed.split("\0").filter(Boolean))].filter((p) => !isDeniedWorkspacePath(p));
  if (paths.length > LISTING_MAX_FILES) { paths = paths.slice(0, LISTING_MAX_FILES); truncated = true; }

  // One log pass for last commit times (newest first: the first sighting of a path wins).
  const last = new Map<string, number>();
  try {
    const log = await git(root, ["log", `-n${LOG_COMMITS}`, "--name-only", "--format=%x00%ct", "-z"], 8000);
    let ct = 0;
    for (const tok of log.split("\0")) {
      if (!tok) continue;
      const m = /^(\d+)\n?(.*)$/s.exec(tok);
      if (m && /^\d{9,}$/.test(tok.split("\n")[0]!)) { ct = Number(m[1]) * 1000; if (m[2]) for (const f of m[2].split("\n")) if (f && !last.has(f)) last.set(f, ct); }
      else for (const f of tok.split("\n")) if (f && !last.has(f)) last.set(f, ct);
    }
  } catch { /* no history */ }

  const files = new Map<string, FileInfo>();
  for (let i = 0; i < paths.length; i += 64) {
    if (Date.now() > deadline) { truncated = true; break; }
    await Promise.all(paths.slice(i, i + 64).map(async (p) => {
      const abs = join(root, p);
      const { lines, binary } = await countLines(abs);
      let lastChange = tracked.has(p) ? last.get(p) : undefined;
      if (lastChange === undefined) { try { lastChange = Math.round((await stat(abs)).mtimeMs); } catch { /* gone */ } }
      const info: FileInfo = { lines, testLines: TEST_RE.test(p) ? lines : 0 };
      if (lastChange !== undefined) info.lastChange = lastChange;
      if (binary) info.binary = true;
      files.set(p, info);
    }));
  }
  return { files, truncated, builtAt: now, sig };
}

function attach(deps: WorkspaceApiDeps): void {
  const b = deps.branches as undefined | { on?: (e: "update", fn: (root: string) => void) => unknown };
  const st = deps.state.listing;
  if (!b?.on || st.listening.has(b)) return;
  st.listening.add(b);
  b.on("update", (root: string) => { st.byRoot.delete(root); try { st.byRoot.delete(realpathSync(root)); } catch { /* gone */ } });
}

async function indexFor(deps: WorkspaceApiDeps, root: string): Promise<Index> {
  attach(deps);
  const st = deps.state.listing;
  const now = (deps.now ?? Date.now)();
  const hit = st.byRoot.get(root);
  if (hit && now - hit.builtAt < LISTING_TTL_MS) return hit;
  const pending = st.building.get(root);
  if (pending) return pending;
  const p = (async () => {
    const sig = await signature(root);
    // Older than the TTL but HEAD and the dirty set are unchanged: keep it.
    if (hit && hit.sig === sig) { hit.builtAt = now; return hit; }
    const idx = await build(root, now, sig);
    st.byRoot.set(root, idx);
    return idx;
  })().finally(() => st.building.delete(root));
  st.building.set(root, p);
  return p;
}

export async function workspaceListing(deps: WorkspaceApiDeps, rootParam: string | null, dirParam: string | null): Promise<WorkspaceListingResponse> {
  const root = await registeredRoot(deps, rootParam);
  let dir = (dirParam ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (dir.includes("\0") || dir.startsWith("/") || dir.split("/").includes("..")) throw new HttpError("invalid_request", "dir must be relative, without .. segments");
  dir = dir.split("/").filter((s) => s && s !== ".").join("/");
  if (dir && isDeniedWorkspacePath(dir)) throw new HttpError("forbidden", "path is not readable through the workspace API", undefined, { reason: "denied" });
  const idx = await indexFor(deps, root);
  const prefix = dir ? `${dir}/` : "";
  const dirs = new Map<string, { path: string; files: number; lines: number; testLines: number; lastChange?: number }>();
  const files: WorkspaceListingResponse["files"] = [];
  for (const [p, f] of idx.files) {
    if (!p.startsWith(prefix)) continue;
    const rest = p.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash < 0) { files.push({ path: p, lines: f.lines, testLines: f.testLines, ...(f.lastChange !== undefined ? { lastChange: f.lastChange } : {}), ...(f.binary ? { binary: true } : {}) }); continue; }
    const dp = prefix + rest.slice(0, slash);
    let d = dirs.get(dp);
    if (!d) dirs.set(dp, d = { path: dp, files: 0, lines: 0, testLines: 0 });
    d.files++; d.lines += f.lines; d.testLines += f.testLines;
    if (f.lastChange !== undefined && (d.lastChange === undefined || f.lastChange > d.lastChange)) d.lastChange = f.lastChange;
  }
  const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : 1);
  return { dir, dirs: [...dirs.values()].sort(byPath), files: files.sort(byPath), ...(idx.truncated ? { truncated: true } : {}) };
}
