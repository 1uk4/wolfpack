// boundary-allow: paths: <opsRoot> and <denLocal> ops-state files (sweep state, backoff, drain, progress, embed cache, work-link queue, plans, proposals, failure counters, lane heads and listings); never <kbBase>/domains entries or sections.
/**
 * curator-state — the shared helpers for the curator's own operational state
 * (progress, drain, backoff, observability, park attempts, embed and split
 * caches, plan and proposal files, rebuild-recovery counters). This is NOT
 * knowledge storage: nothing here is read by anyone but the curator and its
 * status pages. Storage writes live in `../store`. Files that keep their own
 * ops-state or lane files with raw fs say so in a `boundary-allow` header; the
 * boundary test pins that list.
 */
import {
  appendFileSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  statSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  type Dirent,
} from "node:fs";
import { appendFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { atomicWrite } from "@wolfpack/engine";

/** Create a directory (and parents). */
export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

/** Create the parent directory of `file`. */
function ensureParent(file: string): void {
  mkdirSync(dirname(file), { recursive: true });
}

/** Write text, creating the parent dir. Not atomic (status files nobody races on). */
export function writeState(file: string, text: string): void {
  ensureParent(file);
  writeFileSync(file, text);
}

/** Write text atomically (tmp + rename), creating the parent dir. */
export function writeStateAtomic(file: string, text: string): void {
  ensureParent(file);
  atomicWrite(file, text);
}

/**
 * Write `value` as pretty JSON via a pid-scoped tmp file and rename (no fsync).
 * Differs from writeStateExclusive (O_EXCL tmp, never writes through a leftover
 * file or symlink at the tmp path) on purpose: each keeps its callers' old behaviour.
 */
export function writeJsonState(file: string, value: unknown, indent: number | undefined = 2): void {
  ensureParent(file);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, indent));
  renameSync(tmp, file);
}

/** Append one line (the caller supplies its newline), creating the parent dir. */
export function appendState(file: string, text: string): void {
  ensureParent(file);
  appendFileSync(file, text);
}

/**
 * Replace `file` via a pid-scoped temp file written with O_EXCL: a leftover file
 * or planted symlink at the temp path is removed or refused, never written
 * through. A reader sees the old or the new file, never half of one.
 */
export function writeStateExclusive(file: string, text: string): void {
  ensureParent(file);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    unlinkSync(tmp);
  } catch {
    /* none */
  }
  try {
    writeFileSync(tmp, text, { flag: "wx" });
    renameSync(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      /* gone */
    }
    throw e;
  }
}

/** Create `dir` (parent must exist); false when it already exists, any other error throws. */
export function mkdirExclusive(dir: string): boolean {
  try {
    mkdirSync(dir);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
}

/** Create `file` with `text` only if it does not exist (never overwrites); false when it exists, any other error throws. */
export function writeStateNew(file: string, text: string): boolean {
  try {
    writeFileSync(file, text, { flag: "wx" });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
}

/** Read a state file as text; null when it is absent. */
export function readState(file: string): string | null {
  try {
    return readFileSync(file, "utf-8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** True when a state file or directory exists. */
export function stateExists(path: string): boolean {
  return existsSync(path);
}

/** mtime and size of a state file; null when it cannot be statted (absent or unreadable). */
export function statState(file: string): { mtimeMs: number; size: number } | null {
  try {
    const st = statSync(file);
    return { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return null;
  }
}

/** Names in a state directory; [] when it is absent (any other error throws). `dirsOnly` keeps sub-directories only. */
export function listState(dir: string, opts: { dirsOnly?: boolean } = {}): string[] {
  try {
    const names = readdirSync(dir, { withFileTypes: true });
    return names.filter((d) => !opts.dirsOnly || d.isDirectory()).map((d) => d.name);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/** Directory entries of a state directory, with types. Throws on any error (callers that tolerate a missing dir wrap it). */
export function readStateDirents(dir: string): Dirent[] {
  return readdirSync(dir, { withFileTypes: true });
}

/** File names in a state directory. Throws on any error (callers that tolerate a missing dir wrap it). */
export function readStateNames(dir: string): string[] {
  return readdirSync(dir);
}

/**
 * The first `bytes` of a REGULAR file, or undefined. Lane directories are wolf-writable, so a symlink (could point at any
 * hub-readable file), a FIFO or a device (could block the event loop) is refused: lstat first, then open with
 * O_NOFOLLOW | O_NONBLOCK and fstat the descriptor.
 */
export function readStateHead(file: string, bytes: number): string | undefined {
  try {
    const l = lstatSync(file);
    if (!l.isFile() || l.isSymbolicLink()) return undefined;
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!fstatSync(fd).isFile()) return undefined;
      const buf = Buffer.alloc(bytes);
      const n = readSync(fd, buf, 0, bytes, 0);
      return buf.subarray(0, n).toString("utf-8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

/** True for a real directory (not a symlink to one). Lane directories are wolf-writable: never list through a symlinked directory. */
export function isRealDirState(path: string): boolean {
  try {
    const l = lstatSync(path);
    return l.isDirectory() && !l.isSymbolicLink();
  } catch {
    return false;
  }
}

/** lstat of a regular, non-symlink file, or undefined. */
export function regularFileStat(file: string): { mtimeMs: number } | undefined {
  try {
    const l = lstatSync(file);
    return l.isFile() && !l.isSymbolicLink() ? { mtimeMs: l.mtimeMs } : undefined;
  } catch {
    return undefined;
  }
}

/** Remove a state file; absent is fine. */
export function removeState(file: string): void {
  rmSync(file, { force: true });
}

// ── async variants (the hub's event loop must not block on big files) ───────

/** Async appendState: creates the parent dir, appends the text. */
export async function appendStateAsync(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, text);
}

/** Async writeStateAtomic: pid-scoped temp file, then rename; a failed write leaves no temp file. */
export async function writeStateAtomicAsync(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, text);
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** Async readState: null when absent. */
export async function readStateAsync(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf-8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** Async statState. */
export async function statStateAsync(file: string): Promise<{ mtimeMs: number; size: number } | null> {
  try {
    const st = await stat(file);
    return { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return null;
  }
}
