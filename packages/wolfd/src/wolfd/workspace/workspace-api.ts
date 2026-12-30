import { constants, realpathSync } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { isDeniedWorkspacePath } from "@wolfpack/protocol";
import { HttpError } from "../http-error.js";
import { workspace } from "../adapters/workspace.js";
import type { BaseDiff, ChangeSet, ChangeTracker, BranchIndex, BranchNode } from "../ports/workspace.js";
import { createWorkspaceListingState, type WorkspaceListingState } from "./workspace-listing.js";
import { workspaceTreeOf, type WsContext } from "./workspace-contexts.js";

/** Workspace API read routes (wolfd). Pure over its deps so the server stays a thin switch. */
export interface WorkspaceApiDeps {
  changes: ChangeTracker | undefined;
  branches: BranchIndex | undefined;
  /** Registered roots: the wolf workspace and every thread / sub-agent worktree the server knows. */
  roots: () => string[];
  /** The wolf's den: `<den>/connections` holds service keys and is never served. */
  den?: string;
  /** The workspace context whose dir is exactly this root, if any. */
  contextOf?: (root: string) => WsContext | undefined;
  /** True when this wolf hosts the thread (a change set of another wolf's thread must not be readable here). */
  ownsThread: (threadId: string) => boolean;
  state: WorkspaceApiState;
  now?: () => number;
}

/** Per-server memory of the throttles: last `fresh=1` per root, base diffs per set. */
export interface WorkspaceApiState {
  freshAt: Map<string, number>;
  baseDiffs: Map<string, { at: number; value: Promise<BaseDiff> }>;
  listing: WorkspaceListingState;
}
export const createWorkspaceApiState = (): WorkspaceApiState => ({ freshAt: new Map(), baseDiffs: new Map(), listing: createWorkspaceListingState() });

const FRESH_MIN_INTERVAL_MS = 2000;
const BASE_DIFF_TTL_MS = 2000;
const denied = (): never => {
  throw new HttpError("forbidden", "path is not readable through the workspace API", undefined, { reason: "denied" });
};

const FILE_DEFAULT_CAP = 1024 * 1024;
const FILE_MAX_CAP = 2 * 1024 * 1024;

const unavailable = (): never => {
  throw new HttpError("not_found", "workspace API is not available on this wolf");
};

async function realOrUndefined(p: string): Promise<string | undefined> {
  try {
    return await realpath(p);
  } catch {
    return undefined;
  }
}

async function realNearest(p: string): Promise<string> {
  const real = await realOrUndefined(p);
  if (real) return real;
  const parent = dirname(p);
  return parent === p ? p : join(await realNearest(parent), basename(p));
}

const statOrUndefined = (p: string) => stat(p, { bigint: true }).catch(() => undefined);

/** The real path of `root` when it is (a symlink to) a registered root, else 403. */
export async function registeredRoot(deps: WorkspaceApiDeps, root: string | null): Promise<string> {
  if (!root || !isAbsolute(root) || root.includes("\0")) throw new HttpError("invalid_request", "root must be an absolute path");
  const real = await realOrUndefined(root);
  if (real) for (const r of deps.roots()) if ((await realOrUndefined(r)) === real) return real;
  throw new HttpError("forbidden", "root is not a registered workspace root");
}

/** Validate `root` against the registered roots, then hand its real path to `view` (e.g. start a watcher). An unregistered root never reaches `view`. */
export async function viewValidated(deps: WorkspaceApiDeps, root: string | null, view: (real: string) => void): Promise<string> {
  const real = await registeredRoot(deps, root);
  view(real);
  return real;
}

export async function workspaceTree(deps: WorkspaceApiDeps, root: string | null, fresh: boolean): Promise<BranchNode> {
  if (!deps.branches) return unavailable();
  const real = await registeredRoot(deps, root);
  const now = (deps.now ?? Date.now)();
  // A fresh=1 inside the minimum interval of the last one on this root is served from the cache.
  const last = deps.state.freshAt.get(real);
  const doFresh = fresh && (last === undefined || now - last >= FRESH_MIN_INTERVAL_MS);
  if (doFresh) deps.state.freshAt.set(real, now);
  try {
    const tree = (d: string) => deps.branches!.tree(d, doFresh ? { fresh: true } : undefined);
    const ctx = deps.contextOf?.(root!) ?? deps.contextOf?.(real);
    return ctx ? await workspaceTreeOf(ctx, tree) : await tree(real);
  } catch (e) {
    throw new HttpError("invalid_request", `not a git worktree root: ${(e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 200)}`);
  }
}

/** Change sets are keyed by their root, so a workspace filter keeps the sets whose root lies inside the workspace dir. */
export function threadChangeList(deps: WorkspaceApiDeps, threadId: string, workspaceDir?: string): { sets: ChangeSet[] } {
  const sets = (deps.changes ?? unavailable()).listSets(threadId);
  if (!workspaceDir) return { sets };
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  }; // macOS: /var vs /private/var
  const dir = real(workspaceDir);
  const pre = dir.endsWith(sep) ? dir : dir + sep;
  return {
    sets: sets.filter((s) => {
      const r = real(s.root);
      return r === dir || r.startsWith(pre);
    }),
  };
}

/**
 * `repo` is a path relative to the workspace dir `root`; the result is the repo's absolute dir, which must itself be a registered root.
 * Absent `repo`: `root` unchanged. A path that escapes the workspace is rejected.
 */
export async function resolveRepoParam(deps: WorkspaceApiDeps, root: string | null, repo: string | null | undefined): Promise<string | null> {
  if (!repo) return root;
  if (!root) throw new HttpError("invalid_request", "repo needs a workspace root");
  if (repo.includes("\0") || isAbsolute(repo) || repo.split(/[\\/]/).includes(".."))
    throw new HttpError("invalid_request", "repo must be relative to the workspace, without .. segments");
  const abs = join(root, repo);
  const realRoot = await realOrUndefined(root);
  const real = await realOrUndefined(abs);
  if (!realRoot || !real) throw new HttpError("forbidden", "root is not a registered workspace root");
  const pre = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
  if (real !== realRoot && !real.startsWith(pre)) throw new HttpError("forbidden", "repo resolves outside the workspace");
  await registeredRoot(deps, real);
  return real;
}

export function threadChangeSet(deps: WorkspaceApiDeps, threadId: string, setId: string): { set: ChangeSet } {
  const set = (deps.changes ?? unavailable()).getSet(setId);
  if (!set || set.threadId !== threadId) throw new HttpError("not_found", "no such change set");
  return { set };
}

function boundSet(deps: WorkspaceApiDeps, setId: string | null): ChangeSet {
  const set = setId ? (deps.changes ?? unavailable()).getSet(setId) : undefined;
  if (!set || !deps.ownsThread(set.threadId)) throw new HttpError("not_found", "no such change set");
  return set;
}

/** Folders are matched by device and inode, as a case-insensitive disk has many spellings of one; a missing one by name. */
export async function holdsServiceKeys(deps: WorkspaceApiDeps, path: string): Promise<boolean> {
  if (!deps.den) return false;
  const keys = await realNearest(join(deps.den, "connections"));
  const keysStat = await statOrUndefined(keys);
  for (let p = await realNearest(path); ; p = dirname(p)) {
    const s = await statOrUndefined(p);
    if (s ? s.dev === keysStat?.dev && s.ino === keysStat.ino : p.toLowerCase() === keys.toLowerCase()) return true;
    if (dirname(p) === p) return false;
  }
}

function checkRel(rel: string | null): string {
  if (!rel || rel.includes("\0") || isAbsolute(rel) || rel.split(/[\\/]/).includes(".."))
    throw new HttpError("invalid_request", "path must be relative, without .. segments");
  if (isDeniedWorkspacePath(rel)) denied();
  return rel;
}

export async function workspaceDiff(deps: WorkspaceApiDeps, setId: string | null, path: string | null): Promise<{ diff: string }> {
  const set = boundSet(deps, setId);
  const rel = checkRel(path);
  if (await holdsServiceKeys(deps, join(set.root, rel))) denied();
  return { diff: await deps.changes!.getDiff(set.id, rel) };
}

/** The git view of a set, cached about 2 s so a polling console does not spawn git per request. */
export function workspaceBaseDiff(deps: WorkspaceApiDeps, setId: string | null): Promise<BaseDiff> {
  const set = boundSet(deps, setId);
  const now = (deps.now ?? Date.now)();
  const c = deps.state.baseDiffs.get(set.id);
  if (c && now - c.at < BASE_DIFF_TTL_MS) return c.value;
  for (const [k, v] of deps.state.baseDiffs) if (now - v.at >= BASE_DIFF_TTL_MS) deps.state.baseDiffs.delete(k);
  const value = deps.changes!.baseDiff(set.id).then(async (diff) => {
    const files: BaseDiff["files"] = [];
    for (const file of diff.files) if (!(await holdsServiceKeys(deps, join(set.root, file.path)))) files.push(file);
    return { ...diff, files };
  });
  deps.state.baseDiffs.set(set.id, { at: now, value });
  value.catch(() => {
    if (deps.state.baseDiffs.get(set.id)?.value === value) deps.state.baseDiffs.delete(set.id);
  });
  return value;
}

export interface FileResult {
  path: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  content?: string;
}

/** Drop an incomplete UTF-8 sequence at the end of a cut buffer. */
function trimUtf8Tail(b: Buffer): Buffer {
  let i = b.length - 1;
  let cont = 0;
  while (i >= 0 && cont < 3 && (b[i]! & 0xc0) === 0x80) {
    i--;
    cont++;
  }
  if (i < 0) return b;
  const lead = b[i]!;
  const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  return b.length - i < need ? b.subarray(0, i) : b;
}

export async function workspaceFile(deps: WorkspaceApiDeps, root: string | null, rel: string | null, maxParam: string | null): Promise<FileResult> {
  const realRoot = await registeredRoot(deps, root);
  checkRel(rel);
  let cap = FILE_DEFAULT_CAP;
  if (maxParam !== null) {
    const n = Number(maxParam);
    if (!Number.isInteger(n) || n < 1) throw new HttpError("invalid_request", "max must be a positive integer");
    cap = Math.min(n, FILE_MAX_CAP);
  }
  const prefix = realRoot.endsWith(sep) ? realRoot : realRoot + sep; // realRoot is "/" when the root is the filesystem root
  const inside = (p: string) => p === realRoot || p.startsWith(prefix);
  let target: string;
  try {
    target = await realpath(join(realRoot, rel!));
  } catch {
    throw new HttpError("not_found", "no such file");
  }
  if (!inside(target)) throw new HttpError("forbidden", "path resolves outside the root");
  if (isDeniedWorkspacePath(relative(realRoot, target))) denied(); // a symlink to a secret is still a secret
  if (await holdsServiceKeys(deps, target)) denied();
  let fh;
  try {
    fh = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new HttpError("not_found", "no such file");
  }
  try {
    // The path may have been swapped for a symlink between realpath and open: re-check the name now, and stat the descriptor.
    const again = await realOrUndefined(target);
    if (again !== target || !inside(again)) throw new HttpError("forbidden", "path resolves outside the root");
    const st = await fh.stat();
    if (!st.isFile()) throw new HttpError("invalid_request", "not a regular file");
    const buf = Buffer.alloc(cap + 1);
    let got = 0;
    while (got < cap + 1) {
      const { bytesRead } = await fh.read(buf, got, cap + 1 - got, got);
      if (bytesRead === 0) break;
      got += bytesRead;
    }
    const truncated = got > cap;
    let data: Buffer = buf.subarray(0, Math.min(got, cap));
    // Binary sniff on the first 8000 bytes only; isBinaryBuffer's size rule must not hide an over-cap text file.
    if (data.subarray(0, 8000).includes(0) || workspace().isBinaryBuffer(data.subarray(0, 8000)))
      return { path: rel!, size: st.size, binary: true, truncated: false };
    if (truncated) data = trimUtf8Tail(data);
    return { path: rel!, size: st.size, binary: false, truncated, content: data.toString("utf8") };
  } finally {
    await fh.close();
  }
}
