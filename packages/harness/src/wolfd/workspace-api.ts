import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, join, sep } from "node:path";
import { HttpError } from "./http-error.js";
import { isBinaryBuffer } from "./changes/snapshots.js";
import type { BaseDiff, ChangeSet, ChangeTracker } from "./changes/index.js";
import type { BranchIndex, BranchNode } from "./branches/index.js";

/** Workspace API read routes (wolfd). Pure over its deps so the server stays a thin switch. */
export interface WorkspaceApiDeps {
  changes: ChangeTracker | undefined;
  branches: BranchIndex | undefined;
  /** Registered roots: the wolf workspace and every thread / sub-agent worktree the server knows. */
  roots: () => string[];
}

export const FILE_DEFAULT_CAP = 1024 * 1024;
export const FILE_MAX_CAP = 2 * 1024 * 1024;

const unavailable = (): never => { throw new HttpError("not_found", "workspace API is not available on this wolf"); };

async function realOrUndefined(p: string): Promise<string | undefined> {
  try { return await realpath(p); } catch { return undefined; }
}

/** The real path of `root` when it is (a symlink to) a registered root, else 403. */
export async function registeredRoot(deps: WorkspaceApiDeps, root: string | null): Promise<string> {
  if (!root || !isAbsolute(root) || root.includes("\0")) throw new HttpError("invalid_request", "root must be an absolute path");
  const real = await realOrUndefined(root);
  if (real) for (const r of deps.roots()) if ((await realOrUndefined(r)) === real) return real;
  throw new HttpError("forbidden", "root is not a registered workspace root");
}

export async function workspaceTree(deps: WorkspaceApiDeps, root: string | null, fresh: boolean): Promise<BranchNode> {
  if (!deps.branches) return unavailable();
  const real = await registeredRoot(deps, root);
  try {
    return await deps.branches.tree(real, fresh ? { fresh: true } : undefined);
  } catch (e) {
    throw new HttpError("invalid_request", `not a git worktree root: ${(e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 200)}`);
  }
}

export function threadChanges(deps: WorkspaceApiDeps, threadId: string, setId: string | null): { sets: ChangeSet[] } | { set: ChangeSet } {
  const t = deps.changes ?? unavailable();
  if (setId) {
    const set = t.getSet(setId);
    if (!set || set.threadId !== threadId) throw new HttpError("not_found", "no such change set");
    return { set };
  }
  return { sets: t.listSets(threadId) };
}

export async function workspaceDiff(deps: WorkspaceApiDeps, setId: string | null, path: string | null, base: boolean): Promise<{ diff: string } | BaseDiff> {
  const t = deps.changes ?? unavailable();
  if (!setId || !t.getSet(setId)) throw new HttpError("not_found", "no such change set");
  if (base) return t.baseDiff(setId);
  if (!path) throw new HttpError("invalid_request", "path is required");
  return { diff: await t.getDiff(setId, path) };
}

export interface FileResult { path: string; size: number; binary: boolean; truncated: boolean; content?: string }

export async function workspaceFile(deps: WorkspaceApiDeps, root: string | null, rel: string | null, maxParam: string | null): Promise<FileResult> {
  const realRoot = await registeredRoot(deps, root);
  if (!rel || rel.includes("\0") || isAbsolute(rel) || rel.split(/[\\/]/).includes("..")) throw new HttpError("invalid_request", "path must be relative, without .. segments");
  let cap = FILE_DEFAULT_CAP;
  if (maxParam !== null) {
    const n = Number(maxParam);
    if (!Number.isInteger(n) || n < 1) throw new HttpError("invalid_request", "max must be a positive integer");
    cap = Math.min(n, FILE_MAX_CAP);
  }
  const abs = join(realRoot, rel);
  let target: string;
  try { target = await realpath(abs); } catch { throw new HttpError("not_found", "no such file"); }
  if (target !== realRoot && !target.startsWith(realRoot + sep)) throw new HttpError("forbidden", "path resolves outside the root");
  const st = await lstat(target);
  if (!st.isFile()) throw new HttpError("invalid_request", "not a regular file");
  const fh = await open(target, "r");
  try {
    const buf = Buffer.alloc(cap + 1);
    const { bytesRead } = await fh.read(buf, 0, cap + 1, 0);
    const truncated = bytesRead > cap;
    const data = buf.subarray(0, Math.min(bytesRead, cap));
    // Binary sniff on the first 8000 bytes only; isBinaryBuffer's size rule must not hide an over-cap text file.
    if (data.subarray(0, 8000).includes(0) || isBinaryBuffer(data.subarray(0, 8000))) return { path: rel, size: st.size, binary: true, truncated: false };
    return { path: rel, size: st.size, binary: false, truncated, content: data.toString("utf8") };
  } finally {
    await fh.close();
  }
}
