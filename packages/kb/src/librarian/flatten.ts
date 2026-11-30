/**
 * flatten.ts — `wolfpack kb flatten`: backfill every section's `entryIds` in _sections.json from the entries' `section:` lines, so the tree
 * file alone records membership. DRY RUN by default (writes nothing). `apply` backs the tree file up, writes the backfill atomically and
 * re-checks. Entry files are never written: apply hashes them before and after and fails if one differs.
 * Entry safety comes first in the report (files, parseable, unparseable, unplaced, listed after apply); tree-shape issues are secondary.
 */
import { copyFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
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

export interface FlattenOptions { kbBase: string; sectionsPath: string; apply?: boolean; now?: () => Date }
export interface FlattenResult {
  report: FlattenReport;
  applied: boolean;
  alreadyFlat: boolean;
  backupPath?: string;
  entryFilesUnchanged?: { unchanged: number; total: number };
  /** Problems that make the run a failure (exit non-zero). */
  violations: string[];
}

type Sec = Record<string, unknown> & { id: string; domain: string; title?: string; entryIds?: string[] };

const readTree = (path: string): Sec[] => JSON.parse(readFileSync(path, "utf-8")) as Sec[];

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
  const sections = readTree(opts.sectionsPath);
  const report = analyzeFlatten(opts.kbBase, sections);
  const alreadyFlat = report.sectionsToChange === 0;
  const res: FlattenResult = { report, applied: false, alreadyFlat, violations: [] };
  if (!opts.apply || alreadyFlat) return res;

  const before = hashEntryFiles(opts.kbBase);
  const stamp = (opts.now?.() ?? new Date()).toISOString().replace(/[:.]/g, "-");
  res.backupPath = `${opts.sectionsPath}.pre-flatten-${stamp}`;
  copyFileSync(opts.sectionsPath, res.backupPath);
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
  const fresh = readTree(opts.sectionsPath);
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
    L.push(`applied: ${apply ? "tree written" : ""}; entry files unchanged: ${r.entryFilesUnchanged!.unchanged}/${r.entryFilesUnchanged!.total}`);
  }
  for (const v of r.violations) L.push(`VIOLATION: ${v}`);
  return L.join("\n");
}
