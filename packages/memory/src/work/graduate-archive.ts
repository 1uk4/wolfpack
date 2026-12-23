/** Graduation reads the Record lines the hub's auto-fold archived (work-wolfpack-9UtZoUZ), so nothing folded is lost. */
import { existsSync, readFileSync } from "node:fs";
import { recordArchiveFile, type KbRoots } from "@wolfpack/kb-core";

/** Most characters of archived lines put back. The graduation input clips the Record section at SECTION_CAP = 8000 (graduate.ts:138, applied at :202), so this leaves room for the surviving lines. */
const ARCHIVE_REINSTATE_MAX = 6000;

const EARLIER = "- Earlier: ";
const textOf = (l: string): string => l.replace(/<!--.*?-->/g, "").trim();
/** The dedupe key of a bullet: its src ids when it has them, else its text. */
const keyOf = (l: string): string => {
  const ids = [...l.matchAll(/<!-- src:([^>]*?) -->/g)].flatMap((m) => m[1]!.split(","));
  return ids.length ? `ids:${ids.join(",")}` : `text:${textOf(l)}`;
};

/**
 * `body` with the archived bullets the Record no longer holds put back at the top of its Record: archived oldest first, then the surviving
 * bullets. The surviving Earlier line is dropped when anything is put back. Past ARCHIVE_REINSTATE_MAX the newest archived lines are kept
 * and a line `(N earlier lines omitted)` leads. No archive or no Record: unchanged.
 */
export function withArchivedRecord(body: string, archive: string | undefined): string {
  if (!archive) return body;
  const lines = body.split("\n");
  const head = lines.findIndex((l) => /^ {0,3}##[ \t]+Record[ \t]*$/.test(l));
  if (head < 0) return body;
  const have = new Set(lines.filter((l) => l.startsWith("- ") && !l.startsWith(EARLIER)).map(keyOf));
  let back: string[] = [];
  for (const l of archive.split("\n")) {
    if (!l.startsWith("- ") || l.startsWith(EARLIER)) continue;
    const k = keyOf(l);
    if (have.has(k)) continue;
    have.add(k);
    back.push(l);
  }
  if (!back.length) return body;
  let omitted = 0;
  let size = 0;
  const kept: string[] = [];
  for (let i = back.length - 1; i >= 0; i--) {
    size += back[i]!.length + 1;
    if (size > ARCHIVE_REINSTATE_MAX && kept.length) {
      omitted = i + 1;
      break;
    }
    kept.unshift(back[i]!);
  }
  back = omitted ? [`_(${omitted} earlier lines omitted)_`, ...kept] : kept;
  const rest = lines.filter((l, i) => i <= head || !l.startsWith(EARLIER));
  let at = head + 1;
  while (at < rest.length && rest[at]!.trim() === "") at++;
  return [...rest.slice(0, at), ...back, ...rest.slice(at)].join("\n");
}

export function readRecordArchive(roots: KbRoots | undefined, workId: string): string | undefined {
  if (!roots) return undefined;
  const p = recordArchiveFile(roots, workId);
  return existsSync(p) ? readFileSync(p, "utf-8") : undefined;
}
