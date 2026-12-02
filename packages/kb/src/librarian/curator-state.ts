// boundary-allow: the single writer of curator ops-state (not knowledge storage).
/**
 * curator-state — the shared helpers for the curator's own operational state
 * (progress, drain, backoff, observability, park attempts, embed and split
 * caches, plan and proposal files, rebuild-recovery counters). This is NOT
 * knowledge storage: nothing here is read by anyone but the curator and its
 * status pages. Storage writes live in `../store`. Files that keep their own
 * ops-state or lane files with raw fs say so in a `boundary-allow` header; the
 * boundary test pins that list.
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { atomicWrite } from "@wolfpack/engine";

/** Create a directory (and parents). */
export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

/** Create the parent directory of `file`. */
export function ensureParent(file: string): void {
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

/** Remove a state file; absent is fine. */
export function removeState(file: string): void {
  rmSync(file, { force: true });
}
