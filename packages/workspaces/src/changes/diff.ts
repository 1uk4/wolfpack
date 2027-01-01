import { createHash } from "node:crypto";
import { devNull } from "node:os";
import { gitRaw, type GitRawResult } from "../git.js";

export type Run = GitRawResult;

export function run(cwd: string, args: string[]): Promise<Run> {
  return gitRaw(cwd, args, { maxBuffer: 32 * 1024 * 1024, lcAll: true });
}

/** Counts for pre-image vs current file. null means absent. `same` when git reports no difference; `failed` when it gave no answer. */
export async function numstat(pre: string | null, cur: string | null): Promise<{ added: number; removed: number; same: boolean; failed?: boolean }> {
  // --no-index exits 1 when the files differ; that is not an error.
  const r = await run(process.cwd(), ["diff", "--no-index", "--numstat", "--", pre ?? devNull, cur ?? devNull]);
  if (r.code === 0) return { added: 0, removed: 0, same: true };
  const m = /^(\d+)\t(\d+)\t/.exec(r.stdout.toString("utf8"));
  const failed = !m && !r.stdout.toString("utf8").startsWith("-\t-\t");
  return { added: m ? Number(m[1]) : 0, removed: m ? Number(m[2]) : 0, same: false, ...(failed ? { failed } : {}) };
}

/** Unified diff of pre vs current; headers are rewritten to a/<rel> b/<rel> so no absolute path leaks. */
export async function diffText(pre: string | null, cur: string | null, rel: string): Promise<string> {
  const r = await run(process.cwd(), ["diff", "--no-index", "--", pre ?? devNull, cur ?? devNull]);
  const lines = r.stdout.toString("utf8").split("\n");
  let inHeader = true;
  return lines
    .map((l) => {
      if (!inHeader) return l;
      if (l.startsWith("@@")) {
        inHeader = false;
        return l;
      }
      if (l.startsWith("diff --git ")) return `diff --git a/${rel} b/${rel}`;
      if (l.startsWith("--- ")) return l.endsWith(devNull) ? l : `--- a/${rel}`;
      if (l.startsWith("+++ ")) return l.endsWith(devNull) ? l : `+++ b/${rel}`;
      return l;
    })
    .join("\n");
}

/** Content of `ref:rel` in the repo at root; null when the path does not exist there; undefined when git failed for any other reason (unknown). */
export async function gitShow(root: string, ref: string, rel: string): Promise<Buffer | null | undefined> {
  // "./" makes the path relative to root (the set root), not to the repository top.
  const r = await run(root, ["show", `${ref}:./${rel}`]);
  if (r.code === 0) return r.stdout;
  return /does not exist in|exists on disk, but not in/.test(r.stderr) ? null : undefined;
}

export async function gitBlobIds(root: string, ref: string): Promise<Map<string, string> | undefined> {
  const r = await run(root, ["ls-tree", "-r", "-z", ref]);
  if (r.code !== 0) return undefined;
  const ids = new Map<string, string>();
  for (const line of r.stdout.toString("utf8").split("\0")) {
    const tab = line.indexOf("\t");
    const [, type, id] = line.slice(0, tab).split(" ");
    if (type === "blob") ids.set(line.slice(tab + 1), id!);
  }
  return ids;
}

export function blobId(content: Buffer, like: string): string {
  return createHash(like.length === 64 ? "sha256" : "sha1")
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest("hex");
}

/** Paths (relative to root) changed against ref, plus untracked files. */
export async function gitChangedPaths(root: string, ref: string): Promise<string[]> {
  const a = await run(root, ["diff", "--name-only", "-z", "--no-renames", "--relative", ref, "--", "."]);
  const b = await run(root, ["ls-files", "-o", "-z", "--exclude-standard", "--", "."]);
  return [...a.stdout.toString("utf8").split("\0"), ...b.stdout.toString("utf8").split("\0")].filter(Boolean);
}

/** HEAD's commit id, or "" when there is none. */
export async function gitHeadSha(root: string): Promise<string> {
  return (await run(root, ["rev-parse", "--verify", "-q", "HEAD"])).stdout.toString("utf8").trim();
}

/**
 * The freshest form of baseRef: its upstream (or origin/<ref>) when the local branch is an ancestor of it, so a home branch
 * that was never fast-forwarded after a merge does not make every merged commit look like this checkout's change.
 * Returns baseRef itself when there is no newer remote-tracking ref. A local base that diverged from its remote (force-push,
 * local-only commits) is kept on purpose: it is not an ancestor, so the local ref is the owner's intended base.
 * A missing upstream (no remote, no tracking branch) exits non-zero with empty stdout and is swallowed.
 */
export async function resolveBaseRef(root: string, baseRef: string): Promise<string> {
  const cands: string[] = [];
  const up = (await run(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", `${baseRef}@{upstream}`])).stdout.toString("utf8").trim();
  if (up) cands.push(up);
  if (!baseRef.startsWith("origin/")) cands.push(`origin/${baseRef}`);
  const localOk = (await run(root, ["rev-parse", "--verify", "-q", `${baseRef}^{commit}`])).code === 0;
  for (const c of [...new Set(cands)]) {
    if ((await run(root, ["rev-parse", "--verify", "-q", `${c}^{commit}`])).code !== 0) continue;
    if (!localOk || (await run(root, ["merge-base", "--is-ancestor", baseRef, c])).code === 0) return c;
  }
  return baseRef;
}

/** The merge-base of HEAD and the freshest baseRef (see resolveBaseRef), or "" when root is not a repo or the ref is unknown. */
export async function gitMergeBase(root: string, baseRef: string, resolved?: string): Promise<string> {
  const ref = resolved ?? (await resolveBaseRef(root, baseRef));
  return (await run(root, ["merge-base", "HEAD", ref])).stdout.toString("utf8").trim();
}
