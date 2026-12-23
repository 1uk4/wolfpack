// boundary-allow: paths: a temp KB it builds in tests; never a real KB.
/**
 * flat-fixture.ts — test helper: a KB whose membership lives only in _sections.json and whose entry files carry NO `section:` line
 * (the flat-entries format). Not used by production code.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { entriesDir, type KbRoots } from "@wolfpack/kb-store/shared";
import { sectionsFile } from "@wolfpack/kb-store/store";

export interface FlatEntry {
  id: string;
  title?: string;
  body?: string;
  summary?: string;
  extra?: string[];
}
interface FlatSection {
  id: string;
  parent?: string | null;
  title?: string;
  entries: Array<string | FlatEntry>;
  summary?: string;
}
export interface FlatKbSpec {
  domain: string;
  sections: FlatSection[];
  /** entry files no section lists (and with no section line): they must still be visible */
  unplaced?: Array<string | FlatEntry>;
  /** entry files that ALSO carry a section: line (a conflicting or legacy line) */
  withLine?: Array<{ id: string; line: string }>;
}

const norm = (e: string | FlatEntry): FlatEntry => (typeof e === "string" ? { id: e } : e);

/** Write entry file `id` for `domain`; `sectionLine` adds a legacy `section:` line. */
export function writeFlatEntry(roots: KbRoots, domain: string, e: string | FlatEntry, sectionLine?: string): void {
  const { id, title = id, body = "body", summary = "s", extra = [] } = norm(e);
  const dir = entriesDir(roots, domain);
  mkdirSync(dir, { recursive: true });
  const lines = [
    "---",
    `id: ${id}`,
    `title: ${title}`,
    `domain: ${domain}`,
    `summary: ${summary}`,
    ...(sectionLine ? [`section: ${sectionLine}`] : []),
    ...extra,
    "---",
    body,
  ];
  writeFileSync(join(dir, `${id}.md`), lines.join("\n"));
}

/** Build the KB under `roots`: entry files without section lines, and `_sections.json` (a bare array) listing them. Returns the section objects written. */
export function buildFlatKb(roots: KbRoots, spec: FlatKbSpec): Array<Record<string, unknown>> {
  const secs = spec.sections.map((s) => ({
    id: s.id,
    domain: spec.domain,
    parent: s.parent ?? null,
    depth: s.parent ? 1 : 0,
    label: s.title ?? s.id,
    title: s.title ?? s.id,
    centroid: [],
    memberCount: s.entries.length,
    childIds: spec.sections.filter((c) => c.parent === s.id).map((c) => c.id),
    entryIds: s.entries.map((e) => norm(e).id).sort(),
    summary: s.summary ?? "s",
    summaryHash: "",
    dirty: false,
    memberCountAtLastLabel: 0,
    created: "2026-11-01",
    updated: "2026-11-01",
  }));
  for (const s of spec.sections) for (const e of s.entries) writeFlatEntry(roots, spec.domain, e);
  for (const e of spec.unplaced ?? []) writeFlatEntry(roots, spec.domain, e);
  for (const w of spec.withLine ?? []) writeFlatEntry(roots, spec.domain, w.id, w.line);
  mkdirSync(dirname(sectionsFile(roots)), { recursive: true });
  writeFileSync(sectionsFile(roots), JSON.stringify(secs, null, 2));
  return secs;
}
