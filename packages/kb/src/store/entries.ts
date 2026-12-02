/**
 * store/entries — entry-file primitives: the one way curate and read list,
 * read and write `<kbBase>/domains/<d>/entries/<id>.md`.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite } from "@wolfpack/engine";
import { type KbRoots, entriesDir } from "../shared/index.js";

/** An entry's raw markdown, or null when the file is absent. */
export function readEntryFile(roots: KbRoots, domain: string, id: string): string | null {
  const path = join(entriesDir(roots, domain), `${id}.md`);
  return existsSync(path) ? readFileSync(path, "utf-8") : null;
}

/** Write an entry file atomically (creates the entries dir). No snapshot, no section bookkeeping: see commitEntry. */
export function writeEntryFile(roots: KbRoots, domain: string, id: string, content: string): void {
  mkdirSync(entriesDir(roots, domain), { recursive: true });
  atomicWrite(join(entriesDir(roots, domain), `${id}.md`), content);
}

/** Entry ids (file names without .md) in a domain, sorted; [] when the domain has no entries dir. `skipDotFiles` drops names starting with ".". */
export function listEntryIds(roots: KbRoots, domain: string, opts: { skipDotFiles?: boolean } = {}): string[] {
  const dir = entriesDir(roots, domain);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md") && !(opts.skipDotFiles && f.startsWith(".")))
    .map((f) => f.slice(0, -3))
    .sort();
}

/** Every entry of a domain with its raw markdown, in id order. */
export function listEntries(roots: KbRoots, domain: string, opts: { skipDotFiles?: boolean } = {}): Array<{ id: string; markdown: string }> {
  return listEntryIds(roots, domain, opts).map((id) => ({ id, markdown: readFileSync(join(entriesDir(roots, domain), `${id}.md`), "utf-8") }));
}

/** Domain names that have a domains/<d> directory, sorted. */
export function listDomainDirs(roots: KbRoots): string[] {
  const root = join(roots.kbBase, "domains");
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
}
