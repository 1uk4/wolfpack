/**
 * store/entries — entry-file primitives: the one way curate and read list,
 * read and write `<kbBase>/domains/<d>/entries/<id>.md`.
 *
 * Reads never check-then-read: a file that vanishes between a listing and its
 * read (a concurrent retire or move) is skipped, not an error.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { atomicWrite } from "@wolfpack/engine";
import { type KbRoots, entriesDir } from "../shared/index.js";
import { sectionsFile } from "./sections.js";

const tryRead = (path: string): string | null => {
  try {
    return readFileSync(path, "utf-8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
};

/** stat that gives undefined for a missing path and throws on anything else, a permission error included. */
const tryStat = (path: string) => statSync(path, { throwIfNoEntry: false });

const tryList = (dir: string): string[] | null => {
  try {
    return readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
};

/** An entry's raw markdown, or null when the file is absent. */
export function readEntryFile(roots: KbRoots, domain: string, id: string): string | null {
  return tryRead(join(entriesDir(roots, domain), `${id}.md`));
}

/** Write an entry file atomically (the engine's tmp + rename, which also creates a missing parent dir, as the sweep patch path always did). No snapshot, no section bookkeeping: see commitEntry. */
export function writeEntryFile(roots: KbRoots, domain: string, id: string, content: string): void {
  atomicWrite(join(entriesDir(roots, domain), `${id}.md`), content);
}

/** Entry ids (file names without .md) in a domain, sorted; [] when the domain has no entries dir. `skipDotFiles` drops names starting with ".". */
export function listEntryIds(roots: KbRoots, domain: string, opts: { skipDotFiles?: boolean } = {}): string[] {
  return listEntryIdsAt(join(roots.kbBase, "domains"), domain, opts);
}

/** listEntryIds addressed by the `domains` directory itself (for callers that hold only that path). */
export function listEntryIdsAt(domainsRoot: string, domain: string, opts: { skipDotFiles?: boolean } = {}): string[] {
  return listEntryIdsIn(join(domainsRoot, domain, "entries"), opts);
}

/** listEntryIds addressed by the entries directory itself. */
export function listEntryIdsIn(entriesPath: string, opts: { skipDotFiles?: boolean } = {}): string[] {
  return (tryList(entriesPath) ?? [])
    .filter((f) => f.endsWith(".md") && !(opts.skipDotFiles && f.startsWith(".")))
    .map((f) => f.slice(0, -3))
    .sort();
}

/** readEntryFile addressed by the `domains` directory itself. */
export function readEntryFileAt(domainsRoot: string, domain: string, id: string): string | null {
  return readEntryFileIn(join(domainsRoot, domain, "entries"), id);
}

/** readEntryFile addressed by the entries directory itself. */
export function readEntryFileIn(entriesPath: string, id: string): string | null {
  return tryRead(join(entriesPath, `${id}.md`));
}

/** Every entry of a domain with its raw markdown, in id order. An entry that vanishes while listing is left out. */
export function listEntries(roots: KbRoots, domain: string, opts: { skipDotFiles?: boolean } = {}): Array<{ id: string; markdown: string }> {
  const out: Array<{ id: string; markdown: string }> = [];
  for (const id of listEntryIds(roots, domain, opts)) {
    const markdown = readEntryFile(roots, domain, id);
    if (markdown !== null) out.push({ id, markdown });
  }
  return out;
}

/** True when the entry file exists. */
export function hasEntryFile(roots: KbRoots, domain: string, id: string): boolean {
  return tryStat(join(entriesDir(roots, domain), `${id}.md`)) !== undefined;
}

/** True when the KB has a domains directory. */
export function hasDomainsDir(roots: KbRoots): boolean {
  return tryStat(join(roots.kbBase, "domains"))?.isDirectory() === true;
}

/** True when the domain has an entries directory. */
export function hasEntriesDir(roots: KbRoots, domain: string): boolean {
  return tryStat(entriesDir(roots, domain))?.isDirectory() === true;
}

/** Size in bytes of an entry file, or null when it is absent (any other error throws). */
export function entryFileSize(roots: KbRoots, domain: string, id: string): number | null {
  return tryStat(join(entriesDir(roots, domain), `${id}.md`))?.size ?? null;
}

const stamp = (path: string): string => {
  const st = tryStat(path);
  return st ? `${st.mtimeMs}:${st.size}:${st.ino}` : "none";
};

/** Change stamp of a domain's entries dir (mtime, size, inode; "none" when absent): equal stamps mean no entry was added or removed. */
export function entriesDirStamp(roots: KbRoots, domain: string): string {
  return stamp(entriesDir(roots, domain));
}

/** mtime in ms of a domain's entries dir; 0 when absent. */
export function entriesDirMtimeMs(roots: KbRoots, domain: string): number {
  return tryStat(entriesDir(roots, domain))?.mtimeMs ?? 0;
}

/** mtime in ms of the sections file; 0 when absent. */
export function sectionsFileMtimeMs(roots: KbRoots): number {
  return tryStat(sectionsFile(roots))?.mtimeMs ?? 0;
}

/** Change stamp of the sections file ("none" when absent). */
export function sectionsFileStamp(roots: KbRoots): string {
  return stamp(sectionsFile(roots));
}

const fullStamp = (st: { mtimeMs: number; size: number; ino: number; ctimeMs: number }) => `${st.mtimeMs}:${st.size}:${st.ino}:${st.ctimeMs}`;

/** Entry files of a domain with their stat stamps (mtime, size, inode, ctime: the tuple the entry cache keys on), sorted by id. Stat calls only. */
function entryStamps(roots: KbRoots, domain: string): Array<{ id: string; path: string; stamp: string }> {
  const dir = entriesDir(roots, domain);
  const names = tryList(dir) ?? [];
  const out: Array<{ id: string; path: string; stamp: string }> = [];
  for (const n of names.sort()) {
    if (!n.endsWith(".md") || n.startsWith(".")) continue;
    const path = join(dir, n);
    const st = tryStat(path);
    if (st) out.push({ id: n.slice(0, -3), path, stamp: fullStamp(st) });
  }
  return out;
}

/** One digest of every entry file's stat stamp in a domain: equal digests mean no entry changed. Stat calls only, no reads. */
export function entryStampDigest(roots: KbRoots, domain: string): string {
  const h = createHash("sha1");
  for (const e of entryStamps(roots, domain)) h.update(`${e.id}\0${e.stamp}\n`);
  return h.digest("hex");
}

const contentHashMemo = new Map<string, { stamp: string; hash: string }>();

/** entry id -> SHA-1 of its bytes, for a domain. A file is read and hashed only when its stat stamp changed since the last call. */
export function entryContentHashes(roots: KbRoots, domain: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of entryStamps(roots, domain)) {
    const hit = contentHashMemo.get(e.path);
    if (hit && hit.stamp === e.stamp) {
      out.set(e.id, hit.hash);
      continue;
    }
    const text = tryRead(e.path);
    if (text === null) continue;
    const hash = createHash("sha1").update(text).digest("hex");
    contentHashMemo.set(e.path, { stamp: e.stamp, hash });
    out.set(e.id, hash);
  }
  return out;
}

/** SHA-1 (hex) of the sections file's bytes; of the empty string when the file is absent. Equal hashes mean the tree did not change. */
export function sectionsFileSha1(roots: KbRoots): string {
  let bytes: Buffer | string = "";
  try {
    bytes = readFileSync(sectionsFile(roots));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  return createHash("sha1").update(bytes).digest("hex");
}

/**
 * `*.md` files of a directory (an entries or work dir) as raw text, sorted by file name. Tolerant on purpose, as the graph
 * reader always was: an unlistable dir gives [] and an unreadable file is skipped, whatever the error.
 */
export function readMarkdownFilesIn(dir: string): Array<{ file: string; text: string }> {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: Array<{ file: string; text: string }> = [];
  for (const file of names.filter((f) => f.endsWith(".md")).sort()) {
    try {
      out.push({ file, text: readFileSync(join(dir, file), "utf-8") });
    } catch {
      continue;
    }
  }
  return out;
}

interface ParsedFile {
  value: unknown;
  mtimeMs: number;
  size: number;
}
/** Parsed `*.md` files per directory, validated by mtime+size. A read replaces its directory's map, so deleted files drop out. */
const parsedDirs = new Map<string, Map<string, ParsedFile>>();
const mdNames = (dir: string): string[] => {
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".md"))
      .sort();
  } catch {
    return [];
  }
};

/**
 * Like `readMarkdownFilesIn`, but returns `parse(text)` per file and keeps it keyed by mtime+size: an unchanged file is neither
 * re-read nor re-parsed (one stat each). `parse` must be the same function for a given dir.
 */
export function readParsedMarkdownIn<T>(dir: string, parse: (text: string) => T): Array<{ file: string; value: T }> {
  const prev = parsedDirs.get(dir);
  const next = new Map<string, ParsedFile>();
  const out: Array<{ file: string; value: T }> = [];
  for (const file of mdNames(dir)) {
    try {
      const st = statSync(join(dir, file));
      let c = prev?.get(file);
      if (!c || c.mtimeMs !== st.mtimeMs || c.size !== st.size)
        c = { value: parse(readFileSync(join(dir, file), "utf-8")), mtimeMs: st.mtimeMs, size: st.size };
      next.set(file, c);
      out.push({ file, value: c.value as T });
    } catch {
      continue;
    }
  }
  parsedDirs.set(dir, next);
  return out;
}

/** Fills the `readParsedMarkdownIn` cache with async reads, yielding to the event loop after every `sliceMs` of parsing, so the later sync read is one stat per file. */
export async function warmParsedMarkdownIn<T>(dir: string, parse: (text: string) => T, sliceMs = 20): Promise<void> {
  const prev = parsedDirs.get(dir);
  const next = new Map<string, ParsedFile>();
  let sliceStart = performance.now();
  for (const file of mdNames(dir)) {
    try {
      const st = await stat(join(dir, file));
      let c = prev?.get(file);
      if (!c || c.mtimeMs !== st.mtimeMs || c.size !== st.size)
        c = { value: parse(await readFile(join(dir, file), "utf-8")), mtimeMs: st.mtimeMs, size: st.size };
      next.set(file, c);
    } catch {
      continue;
    }
    if (performance.now() - sliceStart > sliceMs) {
      await new Promise<void>((r) => setImmediate(r));
      sliceStart = performance.now();
    }
  }
  parsedDirs.set(dir, next);
}

/** The raw text of a domain's `_digest.json`; null when missing. */
export function readDigestFile(domainDir: string): string | null {
  return tryRead(join(domainDir, "_digest.json"));
}

/** Names of the sub-directories of `<kbBase>/domains`, sorted and unfiltered; [] when there is no domains dir (any other error throws). */
export function listDomainDirNames(kbBase: string): string[] {
  try {
    return readdirSync(join(kbBase, "domains"), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/** Domain names that have a domains/<d> directory, sorted; [] when there is no domains dir. */
export function listDomainDirs(roots: KbRoots): string[] {
  return listDomainDirNames(roots.kbBase);
}
