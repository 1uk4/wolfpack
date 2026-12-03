/**
 * The one reader of `local.yaml` (docs/design/restructure/03-pack.md §7.1): this machine's own file.
 * Format = the protocol's LocalFile (`machine`, `base`, `cwd`, `ports`, `sandbox`, `keyRefs`) plus one workerd-owned key,
 * `worktree`: per wolf `{ root?, autosquash? }` (the git worktree block; decision 0031). workerd strips `worktree` before it validates
 * the rest against the strict protocol schema, so the protocol is untouched. `keyRefs` is the only place that names which key
 * slots this machine holds (slot -> where, never a value).
 *
 * Thread F6 will read the worktree block from workspace.yaml: re-point `worktreeOf` (the only accessor), nothing else changes.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { LocalFileSchema, type LocalFile } from "@wolfpack/protocol";
import { parse, parseDocument } from "yaml";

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

/** The worktree block a hand-written wolf.yaml carries under its `workspaces:` mapping (a list there is the KB reads, not this block). */
export function readHandWrittenWorktree(wolfYamlText: string): WorktreeBlock | undefined {
  try {
    const w = (parse(wolfYamlText) as { workspaces?: unknown } | null)?.workspaces;
    if (!w || typeof w !== "object" || Array.isArray(w)) return undefined;
    const b = cleanBlock(w);
    return Object.keys(b).length ? b : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The one-time import (decision 0031): put `block` in local.yaml `worktree.<wolf>` unless the file already has an entry for that wolf
 * (local.yaml wins; re-running changes nothing). Keeps the file's comments. Returns whether it wrote.
 */
export function importWorktree(file: string, wolf: string, block: WorktreeBlock): boolean {
  const doc = parseDocument(readFileSync(file, "utf8"));
  if (doc.hasIn(["worktree", wolf])) return false;
  doc.setIn(["worktree", wolf], block);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, String(doc), { mode: 0o600 });
  renameSync(tmp, file);
  return true;
}
