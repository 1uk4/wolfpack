/**
 * flatten.ts — `wolfpack kb flatten`: backfill every section's `entryIds` in _sections.json from the entries' `section:` lines, so the tree
 * file alone records membership. DRY RUN by default (writes nothing). `apply` backs the tree file up, writes the backfill atomically and
 * re-checks. Entry files are never written: apply hashes them before and after and fails if one differs.
 * Entry safety comes first in the report (files, parseable, unparseable, unplaced, listed after apply); tree-shape issues are secondary.
 */
import { constants, copyFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { atomicWrite, parseFrontmatter } from "@wolfpack/engine";

export interface FlattenDomainReport {
  domain: string;
  filesOnDisk: number;
  parseable: number;
  unparseable: string[];
  /** Parseable entries that would be in no section's entryIds after apply (no section: line, or it names a section this domain lacks). */
  unplaced: string[];
  listedAfterApply: number;
  shape: {
    sections: number;
    withEntryIds: number;
    withoutEntryIds: number;
    emptySections: string[];
    untitledSections: string[];
    danglingEntryIds: Array<{ section: string; entryId: string }>;
    idsInTwoSections: string[];
    missingSectionRefs: Array<{ entryId: string; section: string }>;
    noSectionLine: string[];
  };
}

export interface FlattenReport {
  domains: FlattenDomainReport[];
  /** Sections that would change (their entryIds differ from the section lines). 0 = already flat. */
  sectionsToChange: number;
}

export interface FlattenOptions {
  kbBase: string;
  sectionsPath: string;
  apply?: boolean;
  now?: () => Date;
  /** Apply even though entries are unplaced or unparseable (they stay in no section's entryIds until placed). */
  allowUnplaced?: boolean;
  /** Apply even when a live hub / fresh curator lease is reported. */
  force?: boolean;
  /** Returns a message when a live curator or hub holds the KB (the CLI passes assertNoLiveHub); apply refuses unless force. */
  liveHub?: () => string | null;
  /** Seam for the concurrency check: runs after the backup, right before the tree file is re-checked and written. */
  onBeforeWrite?: () => void;
}
export interface FlattenResult {
  report: FlattenReport;
  applied: boolean;
  alreadyFlat: boolean;
  backupPath?: string;
  entryFilesUnchanged?: { unchanged: number; total: number };
  /** Problems that make the run a failure (exit 1). */
  violations: string[];
  /** Entry-safety findings that need a decision: unplaced or unparseable entries (a dry run exits 2; apply refuses without allowUnplaced). */
  blockers: string[];
}

/** The process exit code for a result: 1 for a violation, 2 for a dry run that found blockers, else 0. */
export function flattenExitCode(r: FlattenResult): number {
  if (r.violations.length) return 1;
  if (!r.applied && r.blockers.length) return 2;
  return 0;
}

type Sec = Record<string, unknown> & { id: string; domain: string; title?: string; entryIds?: string[] };

interface TreeRead { sections: Sec[]; size: number; mtimeMs: number; hash: string }
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

function readTree(path: string): TreeRead {
  const st = statSync(path);
  const raw = readFileSync(path);
  let sections: unknown;
  try { sections = JSON.parse(raw.toString("utf-8")); } catch (e) { throw new Error(`the tree file ${path} is not valid JSON (${e instanceof Error ? e.message : e}); nothing was changed`); }
  if (!Array.isArray(sections)) throw new Error(`the tree file ${path} is not a JSON array of sections; nothing was changed`);
  return { sections: sections as Sec[], size: st.size, mtimeMs: st.mtimeMs, hash: sha(raw) };
}

/** True when the file still has the size, mtime and bytes it had when read. */
function unchangedSince(path: string, t: TreeRead): boolean {
  try {
    const st = statSync(path);
    return st.size === t.size && st.mtimeMs === t.mtimeMs && sha(readFileSync(path)) === t.hash;
  } catch { return false; }
}

/** Back the tree up beside itself without overwriting anything: a name collision gets a numeric suffix. */
function backUp(path: string, stamp: string): string {
  for (let n = 0; ; n++) {
    const dest = `${path}.pre-flatten-${stamp}${n ? `-${n}` : ""}`;
    try { copyFileSync(path, dest, constants.COPYFILE_EXCL); return dest; } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  }
}

interface Scanned { files: number; entries: Map<string, string>; unparseable: string[] } // entries: id -> section line ("" = none)

function scan(kbBase: string, domain: string): Scanned {
  const dir = join(kbBase, "domains", domain, "entries");
  const out: Scanned = { files: 0, entries: new Map(), unparseable: [] };
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith(".md") || f.startsWith(".")) continue;
    out.files++;
    const id = f.slice(0, -3);
    try {
      const raw = readFileSync(join(dir, f), "utf-8");
      if (!raw.startsWith("---")) throw new Error("no frontmatter");
      const fields = parseFrontmatter(raw).fields as Record<string, unknown>;
      out.entries.set(id, String(fields.section ?? ""));
    } catch { out.unparseable.push(id); }
  }
  return out;
}

/** The entryIds each section of `domain` would get: from the section lines, sorted. */
function wanted(sections: Sec[], domain: string, sc: Scanned): Map<string, string[]> {
  const ids = new Set(sections.filter((s) => String(s.domain) === domain).map((s) => String(s.id)));
  const out = new Map<string, string[]>([...ids].map((i) => [i, []]));
  for (const [id, sec] of sc.entries) if (sec && ids.has(sec)) out.get(sec)!.push(id);
  for (const l of out.values()) l.sort();
  return out;
}

export function analyzeFlatten(kbBase: string, sections: Sec[]): FlattenReport {
  const names = new Set(sections.map((s) => String(s.domain)));
  const onDisk = existsSync(join(kbBase, "domains")) ? readdirSync(join(kbBase, "domains")) : [];
  const domains = [...new Set([...names, ...onDisk])].sort();
  const reports: FlattenDomainReport[] = [];
  let toChange = 0;
  for (const domain of domains) {
    const sc = scan(kbBase, domain);
    const mine = sections.filter((s) => String(s.domain) === domain);
    const want = wanted(sections, domain, sc);
    const unplaced: string[] = [], noLine: string[] = [], missingRefs: Array<{ entryId: string; section: string }> = [];
    for (const [id, sec] of sc.entries) {
      if (!sec) { noLine.push(id); unplaced.push(id); }
      else if (!want.has(sec)) { missingRefs.push({ entryId: id, section: sec }); unplaced.push(id); }
    }
    const seen = new Map<string, number>();
    const dangling: Array<{ section: string; entryId: string }> = [];
    for (const s of mine) for (const id of new Set(s.entryIds ?? [])) {
      seen.set(id, (seen.get(id) ?? 0) + 1);
      if (!sc.entries.has(id)) dangling.push({ section: String(s.id), entryId: id });
    }
    for (const s of mine) {
      const w = want.get(String(s.id)) ?? [], h = s.entryIds;
      if (!h || h.length !== w.length || h.some((id, i) => id !== w[i])) toChange++;
    }
    reports.push({
      domain, filesOnDisk: sc.files, parseable: sc.entries.size, unparseable: sc.unparseable,
      unplaced: unplaced.sort(), listedAfterApply: [...want.values()].reduce((n, l) => n + l.length, 0),
      shape: {
        sections: mine.length,
        withEntryIds: mine.filter((s) => s.entryIds).length,
        withoutEntryIds: mine.filter((s) => !s.entryIds).length,
        emptySections: mine.filter((s) => (want.get(String(s.id)) ?? []).length === 0 && !(s.childIds as string[] | undefined)?.length).map((s) => String(s.id)),
        untitledSections: mine.filter((s) => !String(s.title ?? "").trim()).map((s) => String(s.id)),
        danglingEntryIds: dangling,
        idsInTwoSections: [...seen].filter(([, n]) => n > 1).map(([id]) => id).sort(),
        missingSectionRefs: missingRefs,
        noSectionLine: noLine.sort(),
      },
    });
  }
  return { domains: reports, sectionsToChange: toChange };
}

/** sha256 of every entry file under kbBase/domains/<d>/entries, keyed by path. */
export function hashEntryFiles(kbBase: string): Map<string, string> {
  const out = new Map<string, string>();
  const root = join(kbBase, "domains");
  if (!existsSync(root)) return out;
  for (const d of readdirSync(root)) {
    const dir = join(root, d, "entries");
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) if (f.endsWith(".md")) out.set(join(dir, f), createHash("sha256").update(readFileSync(join(dir, f))).digest("hex"));
  }
  return out;
}

export function flatten(opts: FlattenOptions): FlattenResult {
  const read = readTree(opts.sectionsPath);
  const sections = read.sections;
  const report = analyzeFlatten(opts.kbBase, sections);
  const alreadyFlat = report.sectionsToChange === 0;
  const blockers: string[] = [];
  for (const d of report.domains) {
    if (d.unplaced.length) blockers.push(`${d.domain}: ${d.unplaced.length} unplaced entr${d.unplaced.length === 1 ? "y" : "ies"} (in no section after apply)`);
    if (d.unparseable.length) blockers.push(`${d.domain}: ${d.unparseable.length} unparseable entr${d.unparseable.length === 1 ? "y" : "ies"}`);
  }
  const res: FlattenResult = { report, applied: false, alreadyFlat, violations: [], blockers };
  if (!opts.apply) return res;
  if (!opts.force) {
    const live = opts.liveHub?.();
    if (live) { res.violations.push(`refusing --apply: ${live}; stop hubd or pause the curator first (--force overrides)`); return res; }
  }
  if (blockers.length && !opts.allowUnplaced) {
    res.violations.push(`refusing --apply: ${blockers.join("; ")} (resolve them, or pass --allow-unplaced to apply anyway)`);
    return res;
  }
  if (alreadyFlat) return res;

  const before = hashEntryFiles(opts.kbBase);
  const stamp = (opts.now?.() ?? new Date()).toISOString().replace(/[:.]/g, "-");
  const changed = "the tree file changed while flatten was running (size, mtime or content differ from what it read); nothing was written";
  if (!unchangedSince(opts.sectionsPath, read)) { res.violations.push(changed); return res; }
  const backupPath = backUp(opts.sectionsPath, stamp);
  opts.onBeforeWrite?.();
  // re-check right before the write: a concurrent writer (a curator tick, a commit) must not be overwritten by this stale backfill.
  // On a change the backup is removed again (it would copy a tree that is no longer the file) and nothing is written.
  if (!unchangedSince(opts.sectionsPath, read)) { rmSync(backupPath, { force: true }); res.violations.push(`${changed}; the backup was removed`); return res; }
  res.backupPath = backupPath;
  const next = structuredClone(sections);
  for (const d of new Set(next.map((s) => String(s.domain)))) {
    const want = wanted(next, d, scan(opts.kbBase, d));
    for (const s of next) if (String(s.domain) === d) s.entryIds = want.get(String(s.id)) ?? [];
  }
  atomicWrite(opts.sectionsPath, JSON.stringify(next, null, 2));
  res.applied = true;

  const after = hashEntryFiles(opts.kbBase);
  let unchanged = 0;
  for (const [p, h] of before) if (after.get(p) === h) unchanged++;
  res.entryFilesUnchanged = { unchanged, total: before.size };
  if (unchanged !== before.size || after.size !== before.size) res.violations.push(`entry files changed: ${unchanged}/${before.size} unchanged`);

  // re-check from the written file: every parseable entry is listed exactly once, or is in the unplaced list
  const fresh = readTree(opts.sectionsPath).sections;
  res.report = analyzeFlatten(opts.kbBase, fresh);
  for (const dr of res.report.domains) {
    const counts = new Map<string, number>();
    for (const s of fresh) if (String(s.domain) === dr.domain) for (const id of s.entryIds ?? []) counts.set(id, (counts.get(id) ?? 0) + 1);
    const sc = scan(opts.kbBase, dr.domain);
    const unplaced = new Set(dr.unplaced);
    for (const id of sc.entries.keys()) {
      const n = counts.get(id) ?? 0;
      if (unplaced.has(id) ? n !== 0 : n !== 1) res.violations.push(`${dr.domain}: ${id} is listed ${n} time(s)${unplaced.has(id) ? " but is unplaced" : ""}`);
    }
  }
  if (res.report.sectionsToChange !== 0) res.violations.push(`${res.report.sectionsToChange} section(s) still differ after apply`);
  return res;
}

export function formatFlatten(r: FlattenResult, apply: boolean): string {
  const L: string[] = [];
  for (const d of r.report.domains) {
    L.push(`${d.domain}: ${d.filesOnDisk} entry files, ${d.parseable} parseable, ${d.unparseable.length} unparseable, ${d.unplaced.length} unplaced, ${d.listedAfterApply} listed after apply`);
    if (d.unparseable.length) L.push(`  unparseable: ${d.unparseable.join(", ")}`);
    if (d.unplaced.length) L.push(`  unplaced: ${d.unplaced.join(", ")}`);
    const s = d.shape;
    L.push(`  tree: ${s.sections} sections (${s.withEntryIds} with entryIds, ${s.withoutEntryIds} without); ${s.emptySections.length} empty, ${s.untitledSections.length} untitled, ${s.danglingEntryIds.length} dangling ids, ${s.idsInTwoSections.length} ids in two sections, ${s.missingSectionRefs.length} entries naming a missing section, ${s.noSectionLine.length} with no section: line`);
  }
  if (r.alreadyFlat) L.push("already flat: nothing to change");
  else if (!r.applied) L.push(`${r.report.sectionsToChange} section(s) would change; dry run, nothing written (--apply to write)`);
  if (r.applied) {
    L.push(`backup: ${r.backupPath}`);
    L.push(`applied: tree written; entry files unchanged: ${r.entryFilesUnchanged!.unchanged}/${r.entryFilesUnchanged!.total}`);
  }
  if (!apply && r.blockers.length) L.push(`NOT SAFE TO APPLY (dry run exits 2): ${r.blockers.join("; ")}`);
  if (!apply && !r.alreadyFlat) L.push("before --apply: stop hubd or pause the curator first");
  for (const v of r.violations) L.push(`VIOLATION: ${v}`);
  return L.join("\n");
}
