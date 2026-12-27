/**
 * store/retired-entries — retired-but-searchable storage (F8-9, ADR 0010).
 *
 *   <kbBase>/domains/<d>/retired/<id>.md   the retired entry: frontmatter `status: retired`, `retiredAt`, `reason` (+ `retiredInto`)
 *   <kbBase>/domains/<d>/RETIRED.md        its index, same row format as INDEX.md (the lexical search reads it)
 *
 * Retired entries are kept forever; nothing here purges. INDEX.md, entries/, the digest and sections never list them.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite } from "@wolfpack/engine";
import { type KbRoots, entriesDir, retiredDir, retiredIndexFile, entryVersionsDir, versionsDir } from "../shared/index.js";
import { archiveRetiredEntry } from "./versions.js";
import { anchorOf } from "./anchors.js";

const FM = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
/** The keys retire adds. `retiredReason` is namespaced so an entry's own `reason:` survives a retire and a restore; the old `reason:` name is still READ. */
const STRIP = /^(status|retiredAt|retiredReason|retiredInto|retired):.*\n/gm;

export interface RetiredInfo {
  id: string;
  title: string;
  summary: string;
  retiredAt: string;
  reason: string;
  retiredInto?: string;
}

function fmOf(text: string): string {
  return FM.exec(text)?.[1] ?? "";
}
function field(fm: string, key: string): string {
  const v = new RegExp(`^${key}:[ \\t]*(.*)$`, "m").exec(fm)?.[1]?.trim() ?? "";
  if (v.startsWith('"')) {
    try {
      return JSON.parse(v) as string;
    } catch {
      /* plain */
    }
  }
  return v.replace(/^["']|["']$/g, "");
}

/** The retired file's text for an entry file's text: `status: retired`, `retiredAt`, `reason` (and `retiredInto`) added, old retire keys dropped. */
export function retiredText(text: string, o: { at: string; reason?: string; into?: string }): string {
  const extra = `status: retired\nretiredAt: ${o.at}\nretiredReason: ${JSON.stringify(o.reason ?? "")}\n${o.into ? `retiredInto: ${o.into}\n` : ""}`;
  const m = FM.exec(text);
  if (!m) return `---\n${extra}---\n${text}`;
  const head = m[1].replace(/\r?\n?$/, "\n").replace(STRIP, "");
  return `---\n${head}${extra}---\n${text.slice(m[0].length)}`;
}

/** The retired file's text again as a live entry: the retire keys dropped, `status: live`. */
export function liveText(text: string): string {
  const m = FM.exec(text);
  if (!m) return text;
  const head = m[1].replace(/\r?\n?$/, "\n").replace(STRIP, "");
  return `---\n${head}status: live\n---\n${text.slice(m[0].length)}`;
}

function info(id: string, text: string): RetiredInfo {
  const fm = fmOf(text);
  const body = text.slice(FM.exec(text)?.[0].length ?? 0);
  const summary = field(fm, "summary") || body.trim().replace(/\s+/g, " ").slice(0, 200);
  const into = field(fm, "retiredInto");
  return {
    id,
    title: field(fm, "title") || id,
    summary,
    retiredAt: field(fm, "retiredAt"),
    reason: field(fm, "retiredReason") || field(fm, "reason"),
    ...(into ? { retiredInto: into } : {}),
  };
}

/** Ids of the domain's retired entries, sorted. */
function retiredIds(roots: KbRoots, domain: string): string[] {
  try {
    return readdirSync(retiredDir(roots, domain))
      .filter((n) => n.endsWith(".md") && !n.startsWith("."))
      .map((n) => n.slice(0, -3))
      .sort();
  } catch {
    return [];
  }
}

export function readRetired(roots: KbRoots, domain: string, entryId: string): string | null {
  try {
    return readFileSync(join(retiredDir(roots, domain), `${entryId}.md`), "utf-8");
  } catch {
    return null;
  }
}

export function listRetired(roots: KbRoots, domain: string): RetiredInfo[] {
  return retiredIds(roots, domain).flatMap((id) => {
    const t = readRetired(roots, domain, id);
    return t === null ? [] : [info(id, t)];
  });
}

/** RETIRED.md text for a domain's retired entries (rows as INDEX.md: `- [[id|title]] — summary`). */
export function renderRetiredIndexText(domain: string, rows: RetiredInfo[]): string {
  const one = (s: string) => s.replace(/\s+/g, " ").trim();
  return [
    `# ${domain} — retired entries`,
    "",
    `${rows.length} retired entr${rows.length === 1 ? "y" : "ies"}.`,
    "",
    ...rows.map((r) => `- [[${r.id}|${one(r.title).replace(/[\]|]/g, " ")}]]${r.summary ? ` — ${one(r.summary)}` : ""}`),
    "",
  ].join("\n");
}

/**
 * Rebuild `RETIRED.md` from retired/ (removed when nothing is retired). retired/ is the truth and RETIRED.md a projection, so this is also the
 * repair for a crash that left the index stale: retire runs it for every domain it touches, and the owner can run it by hand.
 */
export function rebuildRetiredIndex(roots: KbRoots, domain: string): void {
  const file = retiredIndexFile(roots, domain);
  const rows = listRetired(roots, domain);
  if (!rows.length) {
    try {
      unlinkSync(file);
    } catch {
      /* none */
    }
    return;
  }
  mkdirSync(join(file, ".."), { recursive: true });
  atomicWrite(file, renderRetiredIndexText(domain, rows));
}

/**
 * Retire an entry file: write retired/<id>.md (status flipped, retiredAt, reason), keep the versions/ snapshot as before, remove the
 * entry file, re-render RETIRED.md. Retired file first: a crash leaves both, and a re-run converges.
 */
export function retireEntryFile(roots: KbRoots, domain: string, entryId: string, o: { reason?: string; survivors?: string[]; at?: string } = {}): void {
  const file = join(entriesDir(roots, domain), `${entryId}.md`);
  const text = readFileSync(file, "utf-8");
  const into = o.survivors?.[0] ?? (o.reason ? /\b(?:merged into|moved to)\s+(kb-[A-Za-z0-9-]+)/i.exec(o.reason)?.[1] : undefined);
  mkdirSync(retiredDir(roots, domain), { recursive: true });
  // A retired file already there (an earlier run crashed before removing the live file) is kept: the move finishes, retiredAt stays the first.
  if (!existsSync(join(retiredDir(roots, domain), `${entryId}.md`)))
    atomicWrite(join(retiredDir(roots, domain), `${entryId}.md`), retiredText(text, { at: o.at ?? new Date().toISOString(), reason: o.reason, into }));
  archiveRetiredEntry(roots, domain, entryId, file, o.reason, o.survivors);
  rebuildRetiredIndex(roots, domain);
}

/** The live entry (not `exceptId`) of the domain that holds this anchor, if any. */
function liveAnchorHolder(roots: KbRoots, domain: string, key: string, exceptId: string): string | undefined {
  let names: string[];
  try {
    names = readdirSync(entriesDir(roots, domain));
  } catch {
    return undefined;
  }
  for (const n of names.sort()) {
    if (!n.endsWith(".md") || n.startsWith(".") || n === `${exceptId}.md`) continue;
    try {
      if (anchorOf(readFileSync(join(entriesDir(roots, domain), n), "utf-8")) === key) return n.slice(0, -3);
    } catch {
      /* vanished */
    }
  }
  return undefined;
}

/**
 * Unretire (for F8-8): move retired/<id>.md back to entries/<id>.md as a live entry. Returns false when it is not retired; throws when a
 * live entry already has the id (unless it is already the restored text: a crashed restore finishes) or another live entry holds its anchor. Ledger and section membership are the caller's.
 */
export function restoreRetired(roots: KbRoots, domain: string, entryId: string): boolean {
  const text = readRetired(roots, domain, entryId);
  if (text === null) return false;
  const live = join(entriesDir(roots, domain), `${entryId}.md`);
  const want = liveText(text);
  if (existsSync(live)) {
    // A crash after the live write left both files: when the live file is exactly the restored text, the restore is done.
    if (readFileSync(live, "utf-8") !== want) throw new Error(`cannot restore ${entryId}: a live entry has that id`);
    unlinkSync(join(retiredDir(roots, domain), `${entryId}.md`));
    rebuildRetiredIndex(roots, domain);
    return true;
  }
  const key = anchorOf(text);
  const holder = key ? liveAnchorHolder(roots, domain, key, entryId) : undefined;
  if (key && holder) throw new Error(`cannot restore ${entryId}: anchor ${key} is held by ${holder}`);
  mkdirSync(entriesDir(roots, domain), { recursive: true });
  atomicWrite(live, want);
  unlinkSync(join(retiredDir(roots, domain), `${entryId}.md`));
  rebuildRetiredIndex(roots, domain);
  return true;
}

/**
 * For a caller that retires through the running hub's commit queue (it cannot write retired/ itself): the files of one domain's
 * retirement. `items` are the entry files' texts (read once by the caller); the result is the retired/<id>.md texts and the new RETIRED.md
 * text (the domain's current retired entries plus these). Nothing is written.
 */
export function planRetiredFiles(
  roots: KbRoots,
  domain: string,
  items: Array<{ entryId: string; text: string }>,
  o: { reason?: string; at?: string } = {},
): { files: Array<{ entryId: string; path: string; text: string }>; indexText: string } {
  const at = o.at ?? new Date().toISOString();
  const into = o.reason ? /\b(?:merged into|moved to)\s+(kb-[A-Za-z0-9-]+)/i.exec(o.reason)?.[1] : undefined;
  const files = items.map((i) => ({ entryId: i.entryId, path: `retired/${i.entryId}.md`, text: retiredText(i.text, { at, reason: o.reason, into }) }));
  const rows = new Map(listRetired(roots, domain).map((r) => [r.id, r]));
  for (const f of files) rows.set(f.entryId, info(f.entryId, f.text));
  return {
    files,
    indexText: renderRetiredIndexText(
      domain,
      [...rows.values()].sort((a, b) => a.id.localeCompare(b.id)),
    ),
  };
}

export interface RetiredMigration {
  domain: string;
  entryId: string;
  from: string;
  written: boolean;
  /** Why it was left out (an anchor a live entry holds). */ skipped?: string;
}

/**
 * Index the entries retired before retired/ existed: each `versions/<id>/<ts>-retired.md` (latest) with no retired/<id>.md and no live
 * entry becomes retired/<id>.md. Idempotent; a snapshot whose anchor a live entry holds is skipped and reported (`skipped`). `dryRun` writes nothing and reports what would be indexed. Run by the owner, never at startup.
 */
export function migrateRetiredFromVersions(roots: KbRoots, domain: string, o: { dryRun?: boolean } = {}): RetiredMigration[] {
  const out: RetiredMigration[] = [];
  let ids: string[];
  try {
    ids = readdirSync(versionsDir(roots, domain));
  } catch {
    return out;
  }
  for (const id of ids.sort()) {
    if (!/^kb-[A-Za-z0-9-]+$/.test(id) || existsSync(join(retiredDir(roots, domain), `${id}.md`)) || existsSync(join(entriesDir(roots, domain), `${id}.md`)))
      continue;
    const vdir = entryVersionsDir(roots, domain, id);
    const name = readdirSync(vdir)
      .filter((n) => n.endsWith("-retired.md"))
      .sort()
      .pop();
    if (!name) continue;
    const text = readFileSync(join(vdir, name), "utf-8");
    const fm = fmOf(text);
    const at = name.slice(0, -"-retired.md".length).replace(/T(\d\d)-(\d\d)-(\d\d)/, "T$1:$2:$3");
    const key = anchorOf(text);
    const holder = key ? liveAnchorHolder(roots, domain, key, id) : undefined;
    if (key && holder) {
      out.push({ domain, entryId: id, from: `versions/${id}/${name}`, written: false, skipped: `anchor ${key} is held by ${holder}` });
      continue;
    }
    if (!o.dryRun) {
      mkdirSync(retiredDir(roots, domain), { recursive: true });
      atomicWrite(
        join(retiredDir(roots, domain), `${id}.md`),
        retiredText(text, { at, reason: field(fm, "retired") || undefined, into: field(fm, "retiredInto") || undefined }),
      );
    }
    out.push({ domain, entryId: id, from: `versions/${id}/${name}`, written: !o.dryRun });
  }
  if (out.some((m) => m.written) && !o.dryRun) rebuildRetiredIndex(roots, domain);
  return out;
}

/** Kept name for callers of the first cut. */
export const renderRetiredIndex = rebuildRetiredIndex;
