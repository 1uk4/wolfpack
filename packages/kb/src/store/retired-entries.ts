/**
 * store/retired-entries — retired-but-searchable storage (F8-9, ADR 0006).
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

const FM = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const STRIP = /^(status|retiredAt|reason|retiredInto|retired):.*\n/gm;

export interface RetiredInfo { id: string; title: string; summary: string; retiredAt: string; reason: string; retiredInto?: string }

function fmOf(text: string): string { return FM.exec(text)?.[1] ?? ""; }
function field(fm: string, key: string): string {
  const v = new RegExp(`^${key}:[ \\t]*(.*)$`, "m").exec(fm)?.[1]?.trim() ?? "";
  if (v.startsWith('"')) { try { return JSON.parse(v) as string; } catch { /* plain */ } }
  return v.replace(/^["']|["']$/g, "");
}

/** The retired file's text for an entry file's text: `status: retired`, `retiredAt`, `reason` (and `retiredInto`) added, old retire keys dropped. */
export function retiredText(text: string, o: { at: string; reason?: string; into?: string }): string {
  const extra = `status: retired\nretiredAt: ${o.at}\nreason: ${JSON.stringify(o.reason ?? "")}\n${o.into ? `retiredInto: ${o.into}\n` : ""}`;
  const m = FM.exec(text);
  if (!m) return `---\n${extra}---\n${text}`;
  const head = m[1].replace(/\r?\n?$/, "\n").replace(STRIP, "");
  return `---\n${head}${extra}---\n${text.slice(m[0].length)}`;
}

/** The retired file's text again as a live entry: the retire keys dropped, `status: live`. */
function liveText(text: string): string {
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
  return { id, title: field(fm, "title") || id, summary, retiredAt: field(fm, "retiredAt"), reason: field(fm, "reason"), ...(into ? { retiredInto: into } : {}) };
}

/** Ids of the domain's retired entries, sorted. */
function retiredIds(roots: KbRoots, domain: string): string[] {
  try { return readdirSync(retiredDir(roots, domain)).filter((n) => n.endsWith(".md") && !n.startsWith(".")).map((n) => n.slice(0, -3)).sort(); } catch { return []; }
}

export function readRetired(roots: KbRoots, domain: string, entryId: string): string | null {
  try { return readFileSync(join(retiredDir(roots, domain), `${entryId}.md`), "utf-8"); } catch { return null; }
}

export function listRetired(roots: KbRoots, domain: string): RetiredInfo[] {
  return retiredIds(roots, domain).flatMap((id) => { const t = readRetired(roots, domain, id); return t === null ? [] : [info(id, t)]; });
}

/** RETIRED.md text for a domain's retired entries (rows as INDEX.md: `- [[id|title]] — summary`). */
export function renderRetiredIndexText(domain: string, rows: RetiredInfo[]): string {
  const one = (s: string) => s.replace(/\s+/g, " ").trim();
  return [`# ${domain} — retired entries`, "", `${rows.length} retired entr${rows.length === 1 ? "y" : "ies"}.`, "",
    ...rows.map((r) => `- [[${r.id}|${one(r.title).replace(/[\]|]/g, " ")}]]${r.summary ? ` — ${one(r.summary)}` : ""}`), ""].join("\n");
}

/** Re-render `RETIRED.md` from retired/ (removed when nothing is retired). */
export function renderRetiredIndex(roots: KbRoots, domain: string): void {
  const file = retiredIndexFile(roots, domain);
  const rows = listRetired(roots, domain);
  if (!rows.length) { try { unlinkSync(file); } catch { /* none */ } return; }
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
  atomicWrite(join(retiredDir(roots, domain), `${entryId}.md`), retiredText(text, { at: o.at ?? new Date().toISOString(), reason: o.reason, into }));
  archiveRetiredEntry(roots, domain, entryId, file, o.reason, o.survivors);
  renderRetiredIndex(roots, domain);
}

/**
 * Unretire (for F8-8): move retired/<id>.md back to entries/<id>.md as a live entry. Returns false when it is not retired; throws when a
 * live entry already has the id. Ledger and section membership are the caller's.
 */
export function restoreRetired(roots: KbRoots, domain: string, entryId: string): boolean {
  const text = readRetired(roots, domain, entryId);
  if (text === null) return false;
  const live = join(entriesDir(roots, domain), `${entryId}.md`);
  if (existsSync(live)) throw new Error(`cannot restore ${entryId}: a live entry has that id`);
  mkdirSync(entriesDir(roots, domain), { recursive: true });
  atomicWrite(live, liveText(text));
  unlinkSync(join(retiredDir(roots, domain), `${entryId}.md`));
  renderRetiredIndex(roots, domain);
  return true;
}

/**
 * For a caller that retires through the running hub's commit queue (it cannot write retired/ itself): the files of one domain's
 * retirement. `items` are the entry files' texts (read once by the caller); the result is the retired/<id>.md texts and the new RETIRED.md
 * text (the domain's current retired entries plus these). Nothing is written.
 */
export function planRetiredFiles(roots: KbRoots, domain: string, items: Array<{ entryId: string; text: string }>, o: { reason?: string; at?: string } = {}): { files: Array<{ entryId: string; path: string; text: string }>; indexText: string } {
  const at = o.at ?? new Date().toISOString();
  const into = o.reason ? /\b(?:merged into|moved to)\s+(kb-[A-Za-z0-9-]+)/i.exec(o.reason)?.[1] : undefined;
  const files = items.map((i) => ({ entryId: i.entryId, path: `retired/${i.entryId}.md`, text: retiredText(i.text, { at, reason: o.reason, into }) }));
  const rows = new Map(listRetired(roots, domain).map((r) => [r.id, r]));
  for (const f of files) rows.set(f.entryId, info(f.entryId, f.text));
  return { files, indexText: renderRetiredIndexText(domain, [...rows.values()].sort((a, b) => a.id.localeCompare(b.id))) };
}

export interface RetiredMigration { domain: string; entryId: string; from: string; written: boolean }

/**
 * Index the entries retired before retired/ existed: each `versions/<id>/<ts>-retired.md` (latest) with no retired/<id>.md and no live
 * entry becomes retired/<id>.md. Idempotent; `dryRun` writes nothing and reports what would be indexed. Run by the owner, never at startup.
 */
export function migrateRetiredFromVersions(roots: KbRoots, domain: string, o: { dryRun?: boolean } = {}): RetiredMigration[] {
  const out: RetiredMigration[] = [];
  let ids: string[];
  try { ids = readdirSync(versionsDir(roots, domain)); } catch { return out; }
  for (const id of ids.sort()) {
    if (!/^kb-[A-Za-z0-9-]+$/.test(id) || existsSync(join(retiredDir(roots, domain), `${id}.md`)) || existsSync(join(entriesDir(roots, domain), `${id}.md`))) continue;
    const vdir = entryVersionsDir(roots, domain, id);
    const name = readdirSync(vdir).filter((n) => n.endsWith("-retired.md")).sort().pop();
    if (!name) continue;
    const text = readFileSync(join(vdir, name), "utf-8");
    const fm = fmOf(text);
    const at = name.slice(0, -"-retired.md".length).replace(/T(\d\d)-(\d\d)-(\d\d)/, "T$1:$2:$3");
    if (!o.dryRun) {
      mkdirSync(retiredDir(roots, domain), { recursive: true });
      atomicWrite(join(retiredDir(roots, domain), `${id}.md`), retiredText(text, { at, reason: field(fm, "retired") || undefined, into: field(fm, "retiredInto") || undefined }));
    }
    out.push({ domain, entryId: id, from: `versions/${id}/${name}`, written: !o.dryRun });
  }
  if (out.length && !o.dryRun) renderRetiredIndex(roots, domain);
  return out;
}
