// boundary-debt: backs up and strips entry files directly.
/**
 * sweep-strip — the idle tick removes the `section:` frontmatter line from entry files, once `_sections.json` lists every entry of the
 * domain (membership is then the only record of the tree). Each file is copied into a per-run backup dir first, the write goes through
 * the sweep writer (the hub's locked commit path), and the result is verified: exactly the original minus that one line, else the
 * original is written back and the pass stops. A bounded chunk per tick; a domain with no line left, or with an unlisted entry, costs
 * one cached scan and touches nothing.
 *
 * Backups: <denLocal>/section-line-backup/<run id>/<domain>__<entry id>.md (+ `-N` before .md on a name collision), with STRIP-BACKUP.json
 * written first. The run id is the UTC timestamp (`-N` appended when the directory exists).
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { statSync } from "node:fs";
import { join } from "node:path";
import type { KbRoots } from "../shared/index.js";
import { entriesDir } from "../shared/index.js";
import { readSectionIndex, sectionsFile } from "./sections.js";
import { listEntryFiles, readEntryCached } from "./entry-cache.js";
import type { SweepWriter } from "./sweep-writer.js";

export const STRIP_BACKUP_DIR = "section-line-backup";
export const STRIP_MARKER = "STRIP-BACKUP.json";
export const STRIP_PER_TICK = 20;

export interface StripDeps {
  roots: KbRoots;
  writer: Pick<SweepWriter, "patchEntry" | "gitCommit">;
  notify?: (msg: string) => void;
  limit?: number;
  /** Run id (UTC timestamp, file-name safe); injectable for tests. */
  now?: () => string;
}

/**
 * The text without its single frontmatter `section:` line, or null when there is not exactly one plain single-line one (two lines,
 * a multi-line value, no frontmatter). Accepts CRLF and a leading byte-order mark; both are kept as they were.
 */
function withoutSectionLine(input: string): string | null {
  const bom = input.startsWith("\uFEFF") ? "\uFEFF" : "";
  const text = input.slice(bom.length);
  if (!/^---\r?\n/.test(text)) return null;
  const end = text.indexOf("\n---", 3);
  if (end < 0) return null;
  const lines = text.slice(0, end + 1).split("\n"); // frontmatter lines (+ trailing "")
  const at = lines.map((l, i) => (/^section:/.test(l) ? i : -1)).filter((i) => i >= 0);
  if (at.length !== 1) return null;
  if (/^[ \t]/.test(lines[at[0]!+1] ?? "")) return null; // continuation line: a multi-line value
  lines.splice(at[0]!, 1);
  return bom + lines.join("\n") + text.slice(end + 1);
}

/** True when the frontmatter block has a line starting `section:`. */
function hasSectionLine(raw: string): boolean {
  const end = raw.indexOf("\n---", 3);
  return end >= 0 && /^section:/m.test(raw.slice(0, end + 1));
}

/** Domains scanned with no strippable line left: entries dir → its mtime + the sections file stat when that was found. A settled domain costs two stats. Per process. */
const settled = new Map<string, string>();
const statKey = (path: string): string => { try { const st = statSync(path); return `${st.mtimeMs}:${st.size}:${st.ino}`; } catch { return "none"; } };

/** Files that still carry a section: line the strip cannot remove safely (path → already warned). Per process. */
const unstrippable = new Set<string>();

function makeRunDir(roots: KbRoots, id: string): string {
  const parent = join(roots.denLocal, STRIP_BACKUP_DIR);
  mkdirSync(parent, { recursive: true });
  for (let n = 0; ; n++) {
    const dir = join(parent, n === 0 ? id : `${id}-${n}`);
    try {
      mkdirSync(dir);
      writeFileSync(join(dir, STRIP_MARKER), JSON.stringify({ kind: "section-line-strip", createdAt: new Date().toISOString(), note: "originals of entry files before their section: line was removed (membership lives in _sections.json)" }, null, 2));
      return dir;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
}

/** Writes the original text as read (not a copy of the live file) so the backup is exactly what the strip compared against. */
function backupFile(original: string, dir: string, domain: string, id: string): void {
  for (let n = 0; ; n++) {
    try {
      writeFileSync(join(dir, `${domain}__${id}${n === 0 ? "" : `-${n}`}.md`), original, { flag: "wx" });
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
}

/** Returns how many entries lost their line this tick. */
export async function stripSectionLines(deps: StripDeps): Promise<number> {
  const { roots, writer } = deps;
  const limit = deps.limit ?? STRIP_PER_TICK;
  const domainsRoot = join(roots.kbBase, "domains");
  if (!existsSync(domainsRoot)) return 0;
  let listedIdx: Map<string, string> | undefined; // read on first use: a settled KB never needs it
  const listed = { has: (id: string) => (listedIdx ??= readSectionIndex(roots)).has(id) };
  const todo: Array<{ domain: string; id: string; path: string }> = [];
  for (const domain of readdirSync(domainsRoot).filter((d) => !d.startsWith(".")).sort()) {
    const dir = entriesDir(roots, domain);
    if (!existsSync(dir)) continue;
    const key = `${statKey(dir)}|${statKey(sectionsFile(roots))}`;
    if (settled.get(dir) === key) continue;
    const files = listEntryFiles(dir).filter((f) => !f.startsWith("."));
    if (files.some((f) => !listed.has(f.slice(0, -3)))) continue; // membership incomplete: the line may still be the only record
    const before = todo.length;
    let cut = false;
    for (const f of files) {
      if (todo.length >= limit) { cut = true; break; }
      const path = join(dir, f);
      if (unstrippable.has(path)) continue;
      try {
        const e = readEntryCached(path);
        if (!e || !hasSectionLine(e.raw)) continue; // the raw text, not fields: the parser does not read CRLF or a BOM
        if (withoutSectionLine(e.raw) === null) {
          unstrippable.add(path);
          console.warn(`sweep: strip skips ${domain}/${f.slice(0, -3)}: its section: line is not a single plain line (left as it is)`);
          continue;
        }
        todo.push({ domain, id: f.slice(0, -3), path });
      } catch { /* unreadable: skipped */ }
    }
    if (!cut && todo.length === before) settled.set(dir, key); // nothing left to strip here (the rest are warned about)
  }
  if (!todo.length) return 0;
  const backupDir = makeRunDir(roots, (deps.now ?? (() => new Date().toISOString().replace(/[:.]/g, "-")))());
  let done = 0;
  for (const t of todo) {
    const original = readFileSync(t.path, "utf8");
    const expected = withoutSectionLine(original);
    if (expected === null) continue;
    backupFile(original, backupDir, t.domain, t.id);
    try {
      await writer.patchEntry(roots, t.domain, t.id, expected);
    } catch (e) {
      deps.notify?.(`sweep: strip stopped: ${t.domain}/${t.id} could not be written (${e instanceof Error ? e.message : String(e)}); its original is in ${backupDir}`);
      break;
    }
    if (readFileSync(t.path, "utf8") !== expected) {
      await writer.patchEntry(roots, t.domain, t.id, original);
      deps.notify?.(`sweep: strip stopped: ${t.domain}/${t.id} did not equal its original minus the section: line; ${readFileSync(t.path, "utf8") === original ? "restored" : "RESTORE FAILED, copy it back"} from ${backupDir}`);
      break;
    }
    done++;
  }
  if (done) {
    await writer.gitCommit(roots, `sweep: stripped the section: line from ${done} entr${done === 1 ? "y" : "ies"}`);
    deps.notify?.(`sweep: stripped the section: line from ${done} ${done === 1 ? "entry" : "entries"} (backup: ${backupDir})`);
  }
  return done;
}
