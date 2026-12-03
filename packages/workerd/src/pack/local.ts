/**
 * The one reader of `local.yaml` (docs/design/restructure/03-pack.md §7.1): this machine's own file.
 * Format = the protocol's LocalFile (`machine`, `base`, `cwd`, `ports`, `sandbox`, `keyRefs`) plus one workerd-owned key,
 * `worktree`: per wolf `{ root?, autosquash? }` (the git worktree block; decision 0031). workerd strips `worktree` before it validates
 * the rest against the strict protocol schema, so the protocol is untouched. `keyRefs` is the only place that names which key
 * slots this machine holds (slot -> where, never a value).
 *
 * Thread F6 will read the worktree block from workspace.yaml: re-point `worktreeOf` (the only accessor), nothing else changes.
 */
import { readFileSync } from "node:fs";
import { LocalFileSchema, type LocalFile } from "@wolfpack/protocol";
import { parse } from "yaml";

export interface WorktreeBlock {
  root?: string;
  autosquash?: boolean;
}

export interface LocalState {
  local: LocalFile;
  /** Per wolf, from local.yaml `worktree:`. */
  worktree: Record<string, WorktreeBlock>;
}

function cleanBlock(v: unknown): WorktreeBlock {
  const b = (v && typeof v === "object" ? v : {}) as { root?: unknown; autosquash?: unknown };
  return { ...(typeof b.root === "string" && b.root ? { root: b.root } : {}), ...(b.autosquash === true ? { autosquash: true } : {}) };
}

/** Parse local.yaml text. Throws on invalid content (the message names the problem). */
export function parseLocal(text: string): LocalState {
  const doc = (parse(text) ?? {}) as Record<string, unknown>;
  const { worktree, ...rest } = doc;
  const local = LocalFileSchema.parse(rest);
  const out: Record<string, WorktreeBlock> = {};
  if (worktree && typeof worktree === "object" && !Array.isArray(worktree)) {
    for (const [wolf, b] of Object.entries(worktree)) {
      const c = cleanBlock(b);
      if (Object.keys(c).length) out[wolf] = c;
    }
  }
  return { local, worktree: out };
}

/** Read local.yaml; undefined when the file does not exist. An invalid file throws (a broken local.yaml must not silently read as empty). */
export function readLocal(file: string): LocalState | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  try {
    return parseLocal(text);
  } catch (e) {
    throw new Error(`${file} is invalid: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** The worktree block of one wolf on this machine (the single accessor F6 re-points). */
export function worktreeOf(state: LocalState | undefined, wolf: string): WorktreeBlock | undefined {
  return state?.worktree[wolf];
}
