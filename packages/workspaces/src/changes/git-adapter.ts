import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gitMergeBase, resolveBaseRef, run } from "./diff.js";
import { isBinaryBuffer, MAX_TEXT_BYTES } from "./snapshots.js";
import type { FileChange, FileStatus } from "./types.js";

export interface BaseDiff {
  files: FileChange[];
  workIds: string[];
  /** The ref actually compared against (the freshest of the base and its remote-tracking ref). */ baseRef?: string;
}

const WORK_ID = /\bwork-[a-z][a-z0-9]*-[A-Za-z0-9]+\b/g;
const out = async (cwd: string, args: string[]) => (await run(cwd, args)).stdout.toString("utf8");

/** Advisory summary of the tree against the merge-base with baseRef. Empty when root is not a repo or the ref is unknown. */
export async function gitBaseDiff(root: string, baseRef: string, skip: (rel: string) => boolean = () => false): Promise<BaseDiff> {
  const ref = await resolveBaseRef(root, baseRef);
  const mb = await gitMergeBase(root, baseRef, ref);
  if (!mb) return { files: [], workIds: [] };
  const [nums, names, status, log] = await Promise.all([
    out(root, ["-c", "core.quotePath=false", "diff", "--numstat", "--no-renames", "--relative", mb, "--", "."]),
    out(root, ["-c", "core.quotePath=false", "diff", "--name-status", "--no-renames", "--relative", mb, "--", "."]),
    // Untracked files, NUL-separated and relative to root (status --porcelain paths are repo-relative, so ls-files is used).
    out(root, ["ls-files", "-o", "--exclude-standard", "-z", "--", "."]),
    out(root, ["log", "--format=%s%n%b", `${mb}..HEAD`]),
  ]);
  const files = new Map<string, FileChange>();
  const st = new Map<string, FileStatus>();
  for (const l of names.split("\n")) {
    const [code, p] = l.split("\t");
    if (code && p) st.set(p, code[0] === "A" ? "A" : code[0] === "D" ? "D" : "M");
  }
  for (const l of nums.split("\n")) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(l);
    if (!m || !st.has(m[3])) continue;
    const binary = m[1] === "-";
    files.set(m[3], { path: m[3], status: st.get(m[3])!, added: binary ? 0 : Number(m[1]), removed: binary ? 0 : Number(m[2]), binary, source: "git" });
  }
  for (const p of status.split("\0")) {
    if (!p || skip(p)) continue;
    let added = 0,
      binary = false;
    try {
      const buf = await readFile(join(root, p));
      binary = buf.length > MAX_TEXT_BYTES || isBinaryBuffer(buf.subarray(0, 8000));
      if (!binary && buf.length) {
        const t = buf.toString("utf8");
        added = t.split("\n").length - (t.endsWith("\n") ? 1 : 0);
      }
    } catch {
      /* vanished */
    }
    files.set(p, { path: p, status: "A", added, removed: 0, binary, source: "git" });
  }
  return {
    files: [...files.values()].filter((f) => !skip(f.path)).sort((a, b) => a.path.localeCompare(b.path)),
    workIds: [...new Set(log.match(WORK_ID) ?? [])],
    baseRef: ref,
  };
}
