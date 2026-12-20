import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type KbRoots, entriesDir } from "../shared/index.js";

/** Read an existing entry's raw markdown for merge input. */
export function readEntryMarkdown(roots: KbRoots, domain: string, id: string): string | null {
  const path = join(entriesDir(roots, domain), `${id}.md`);
  return existsSync(path) ? readFileSync(path, "utf-8") : null;
}
