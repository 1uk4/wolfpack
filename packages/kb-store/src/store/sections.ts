/**
 * sections.ts — Section tree registry (read/write/fold).
 *
 * Mirrors the ledger.ts + registry.ts pattern: events.jsonl is the source of
 * truth, _sections.json is a derived snapshot for fast reads, and the tree
 * is folded on each sweep.
 */
import { existsSync, readFileSync, mkdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { atomicWrite } from "@wolfpack/engine";
import type { KbRoots, KbEvent } from "../shared/index.js";
import { entriesDir } from "../shared/index.js";
import { listEntryFiles, readEntryCached } from "./entry-cache.js";
import type { Section, SectionId, DomainId } from "@wolfpack/kb-core/knowledge";
import { now } from "../shared/ids.js";
import { checkMembership, type MembershipEntry } from "./membership-check.js";

// ── paths ────────────────────────────────────────────────────────────────────

export const sectionsFile = (r: KbRoots) => join(r.denLocal, "sections", "_sections.json");

// ── persistence ──────────────────────────────────────────────────────────────

// The snapshot is ~1 MB: parse it once per (path, mtimeMs, size, ino, ctimeMs). Any outside write changes at least ctime, so it is re-read.
// Callers get their own structuredClone of the parsed value and may mutate it, as with an uncached read.
const sectionsCache = new Map<string, { mtimeMs: number; size: number; ino: number; ctimeMs: number; parsed: Section[]; index?: Map<string, string> }>();

/** The parsed snapshot itself (cached, NOT cloned): read-only for the caller. */
function readParsed(roots: KbRoots): Section[] {
  const file = sectionsFile(roots);
  let st;
  try {
    st = statSync(file);
  } catch {
    sectionsCache.delete(file);
    return [];
  }
  try {
    const hit = sectionsCache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size && hit.ino === st.ino && hit.ctimeMs === st.ctimeMs) return hit.parsed;
    const parsed = JSON.parse(readFileSync(file, "utf-8")) as Section[];
    sectionsCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, ctimeMs: st.ctimeMs, parsed });
    return parsed;
  } catch {
    sectionsCache.delete(file);
    return [];
  }
}

/** The cached snapshot itself, NOT cloned: read-only for the caller (no per-call structuredClone of a ~1 MB tree). */
export function readSectionsShared(roots: KbRoots): readonly Readonly<Section>[] {
  return readParsed(roots);
}

/** Read the current section tree snapshot (a private copy: the caller may mutate it). */
export function readSections(roots: KbRoots): Section[] {
  return structuredClone(readParsed(roots));
}

/** entryId → id of the section whose entryIds lists it. Cached on the same stat key as readSections; callers must not mutate it. */
export function readSectionIndex(roots: KbRoots): Map<string, string> {
  const file = sectionsFile(roots);
  const sections = readParsed(roots); // refreshes the cache entry (or drops it when the file is gone); read-only, no clone
  const hit = sectionsCache.get(file);
  if (hit?.index) return hit.index;
  const index = new Map<string, string>();
  for (const s of sections) for (const id of s.entryIds ?? []) index.set(id, String(s.id));
  if (hit) hit.index = index;
  return index;
}

export interface Membership {
  /** entry id → section id, for every entry that has one (listed in `_sections.json`, else named by its `section:` line). */
  map: Map<string, string>;
  /** Entries on disk with neither: never dropped, readers show them in an "unplaced" bucket. */
  unplaced: string[];
}

/**
 * Where each entry file of `domain` lives in the tree. `_sections.json` entryIds win; an entry no section lists falls back to its `section:` line
 * (a tree from before flat entries, or a write that died between the two); an entry with neither is `unplaced`. One cached read of the
 * snapshot and one pass over the (cached) entry files; no other scan. A listed id with no file is ignored.
 */
export function membershipOf(roots: KbRoots, domain: string): Membership {
  const listed = readSectionIndex(roots);
  const tree = readParsed(roots);
  const known = new Set(tree.map((s) => String(s.id))); // a line naming a section the tree no longer has is stale
  const map = new Map<string, string>();
  const unplaced: string[] = [];
  const dir = entriesDir(roots, domain);
  if (!existsSync(dir)) return { map, unplaced };
  for (const f of listEntryFiles(dir)) {
    if (f.startsWith(".")) continue;
    const id = f.slice(0, -3);
    const hit = listed.get(id);
    if (hit) {
      map.set(id, hit);
      continue;
    }
    let line = "";
    try {
      const e = readEntryCached(join(dir, f));
      if (!e) continue; // not parseable: not an entry
      line = String(e.fields.section ?? "");
    } catch {
      continue;
    }
    if (line && (known.size === 0 || known.has(line))) map.set(id, line);
    else unplaced.push(id);
  }
  unplaced.sort();
  return { map, unplaced };
}

/** entry id → section id from an in-memory tree (a sweep's own array, which runs ahead of the file within a tick). */
export function sectionIndexOf(sections: Section[]): Map<string, string> {
  const index = new Map<string, string>();
  for (const s of sections) for (const id of s.entryIds ?? []) index.set(id, String(s.id));
  return index;
}

/** The same answer for one entry (a caller that already has the file's section line passes it). Listed wins. */
export function sectionOfEntry(roots: KbRoots, entryId: string, sectionLine = ""): string {
  return readSectionIndex(roots).get(entryId) ?? sectionLine;
}

/** Mirror consumers have only `domains/<d>/_digest.json`: entry id → section id from its (nested) sections, including the "Other topics" fold. */
export function digestMembership(digest: { sections?: DigestNode[] } | null | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (nodes: DigestNode[] | undefined): void => {
    for (const n of nodes ?? []) {
      for (const id of n.entryIds ?? []) if (!out.has(id)) out.set(id, String(n.sectionId));
      walk(n.children);
    }
  };
  walk(digest?.sections);
  return out;
}
export interface DigestNode {
  sectionId: string;
  entryIds?: string[];
  children?: DigestNode[];
}

/** Write the section tree snapshot (atomic). */
export function writeSections(roots: KbRoots, sections: Section[]): void {
  const file = sectionsFile(roots);
  mkdirSync(dirname(file), { recursive: true });
  atomicWrite(file, JSON.stringify(sections, null, 2));
}

// ── membership (entryIds) ────────────────────────────────────────────────────

/**
 * Pure, mutating: every move takes the entry out of whichever section lists it and puts it in `to` (null = gone). A section with no entryIds yet is left alone.
 * A `to` that is not in the tree (unknown, created concurrently) leaves the old membership untouched: the entry's section: line still names
 * it, and the self-heal (reconcileEntryIds) lists it once the section exists. Lists stay sorted. Returns true when anything changed.
 */
export function placeEntryIds(sections: Section[], moves: Array<{ id: string; to: string | null }>): boolean {
  if (!moves.length) return false;
  const byId = new Map(sections.map((s) => [String(s.id), s]));
  const target = new Map<string, string | null>();
  for (const m of moves) {
    if (m.to === null || byId.get(m.to)?.entryIds) target.set(m.id, m.to);
    else console.warn(`kb: entry ${m.id} moved to section ${m.to}, which the tree does not list: membership left as it was (the next sweep heals it)`);
  }
  let changed = false;
  for (const s of sections) {
    if (!s.entryIds || !s.entryIds.some((id) => target.has(id))) continue;
    // an entry already listed where it is going stays; everything else leaves
    s.entryIds = s.entryIds.filter((id) => !target.has(id) || target.get(id) === String(s.id));
    changed = true;
  }
  for (const [id, to] of target) {
    const s = to ? byId.get(to) : undefined;
    if (s?.entryIds && !s.entryIds.includes(id)) {
      s.entryIds.push(id);
      s.entryIds.sort();
      changed = true;
    }
  }
  return changed;
}

/** Apply `entry_placed` events (in order) to the tree's entryIds. Mutates. */
export function applyPlacedEvents(sections: Section[], events: KbEvent[]): void {
  const moves: Array<{ id: string; to: string }> = [];
  for (const e of events) if (e.t === "entry_placed") moves.push({ id: e.entryId, to: e.sectionId });
  // last placement of an id wins; placeEntryIds takes the whole batch at once
  placeEntryIds(sections, [...new Map(moves.map((m) => [m.id, m])).values()]);
}

/** Entry ids per section id of a domain, from the `section:` lines (grouped entries included). */
export function scanEntryIds(
  roots: KbRoots,
  domain: string,
  current: Section[] = [],
  prefer: "line" | "listed" = "listed",
  overrides?: ReadonlyMap<string, string>,
  unplaced?: Set<string>,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const dir = entriesDir(roots, domain);
  if (!existsSync(dir)) return out;
  // what `current` (the in-memory tree) lists for this domain: the answer for an entry with no section line, or the winning one when prefer is "listed"
  const known = new Set<string>();
  const listed = new Map<string, string>();
  const lost = new Set<string>();
  for (const s of current)
    if (String(s.domain) === domain) {
      known.add(String(s.id));
      for (const id of s.entryIds ?? []) listed.set(id, String(s.id));
    }
  for (const f of listEntryFiles(dir)) {
    if (f.startsWith(".")) continue;
    try {
      const e = readEntryCached(join(dir, f));
      if (!e) continue;
      const id = f.slice(0, -3);
      const line = String(e.fields.section ?? "");
      const list = listed.get(id) ?? "";
      const sec = overrides?.get(id) || (prefer === "listed" ? (list && known.has(list) ? list : line || list) : line || list);
      if (sec && known.size > 0 && !known.has(sec)) lost.add(id); // its section is gone: never keyed under a section that does not exist
      else if (sec) out.set(sec, [...(out.get(sec) ?? []), id]);
    } catch {
      /* unreadable: skipped */
    }
  }
  if (lost.size) {
    console.warn(
      `kb: ${lost.size} entr${lost.size === 1 ? "y" : "ies"} of ${domain} name a section the tree does not have and are left unplaced (${[...lost].slice(0, 5).join(", ")}${lost.size > 5 ? ", ..." : ""})`,
    );
    if (unplaced) for (const id of lost) unplaced.add(id);
  }
  return out;
}

/** Set entryIds on every section of `domains` from the `section:` lines on disk (a rebuild, a reorg and the backfill use it). Mutates. */
export function syncEntryIds(roots: KbRoots, sections: Section[], domains: Iterable<string>, overrides?: ReadonlyMap<string, string>): void {
  for (const d of new Set(domains)) {
    const scan = scanEntryIds(roots, d, sections, "listed", overrides);
    for (const s of sections) if (String(s.domain) === d) s.entryIds = (scan.get(String(s.id)) ?? []).sort();
  }
}

/**
 * Self-heal: re-derive entryIds of `domains` from the section lines and report how many sections disagreed (0 = already right, nothing changed).
 * Covers a tick that died before its tree write, a rollback to a writer that ignored entryIds, dangling ids of a crashed retire. Mutates.
 */
export function reconcileEntryIds(roots: KbRoots, sections: Section[], domains: Iterable<string>): number {
  let bad = 0;
  for (const d of new Set(domains)) {
    const scan = scanEntryIds(roots, d, sections);
    for (const s of sections) {
      if (String(s.domain) !== d) continue;
      const want = (scan.get(String(s.id)) ?? []).sort();
      const have = s.entryIds;
      if (have && have.length === want.length && have.every((id, i) => id === want[i])) continue;
      s.entryIds = want;
      bad++;
    }
  }
  return bad;
}

/**
 * The sweep's final tree write. Reconcile the touched domains from the section lines, take the untouched domains' entryIds from the file
 * as it is now, write: read, merge and write with nothing awaited in between, so the caller's one lock hold covers all of it.
 * Mutates `sections`. Returns how many sections' entryIds the reconcile changed.
 */
export function writeSectionsMerged(
  roots: KbRoots,
  sections: Section[],
  touchedDomains: ReadonlySet<string>,
  moves: Array<{ id: string; to: string | null }> = [],
): number {
  // The file as it is now is the base for EVERY domain (a commit that landed since this caller read the tree is listed there); the caller's own
  // recorded `moves` go on top. The caller's in-memory entryIds are never written back.
  const disk = new Map(readSections(roots).map((s) => [String(s.id), s]));
  for (const s of sections) if (disk.get(String(s.id))?.entryIds) s.entryIds = [...disk.get(String(s.id))!.entryIds!];
  placeEntryIds(sections, moves);
  const healed = reconcileEntryIds(roots, sections, touchedDomains);
  writeSections(roots, sections);
  return healed;
}

/**
 * A one-domain tree write (ancestor repair, split): the OTHER domains' sections are taken from the file as it is now (a concurrent commit may
 * have changed their entryIds or a sweep elsewhere their tree), `sections` replaces this domain's. Read, merge and write with nothing awaited
 * in between, so the caller's one lock hold covers all of it.
 *   reconcile: true  - this domain's entryIds are re-derived from the section lines (the post-move write).
 *   reconcile: false - sections the file already lists keep the FILE's entryIds (a concurrent commit into this domain survives); new ones keep
 *                      their own; then `moves` are applied on top (a split's planned membership). Nothing is derived from the lines, so the
 *                      tree can run ahead of the entry writes that follow it.
 * `fallbackOthers` stands in for the other domains only when the file is missing or unreadable. Mutates `sections`.
 */
export function writeDomainMerged(
  roots: KbRoots,
  domain: string,
  sections: Section[],
  opts: { reconcile: boolean; moves?: Array<{ id: string; to: string | null }>; fallbackOthers?: Section[] },
): void {
  const disk = readSections(roots);
  const others = disk.length ? disk.filter((s) => String(s.domain) !== domain) : (opts.fallbackOthers ?? []).filter((s) => String(s.domain) !== domain);
  // the file's membership is the base either way (new sections keep their own list); the caller's own moves go on top; reconcile also drops ids with no file
  const onDisk = new Map(disk.filter((s) => String(s.domain) === domain).map((s) => [String(s.id), s]));
  for (const s of sections) {
    const d = onDisk.get(String(s.id));
    if (d?.entryIds) s.entryIds = [...d.entryIds];
  }
  placeEntryIds(sections, opts.moves ?? []);
  if (opts.reconcile) reconcileEntryIds(roots, sections, [domain]);
  writeSections(roots, [...others, ...sections]);
}

/** Read-only: per domain of the tree, how many entries carry a section line and how many entryIds disagree with those lines (checkMembership). Nothing is written. */
export function membershipReport(roots: KbRoots): Array<{ domain: string; entries: number; disagreements: number }> {
  const sections = readSections(roots);
  return [...new Set(sections.map((s) => String(s.domain)))].sort().map((domain) => {
    const entries: MembershipEntry[] = [];
    for (const [section, ids] of scanEntryIds(roots, domain, sections)) for (const id of ids) entries.push({ id, section });
    const mine = sections.filter((s) => String(s.domain) === domain).map((s) => ({ id: String(s.id), entryIds: s.entryIds }));
    return { domain, entries: entries.length, disagreements: checkMembership(entries, mine).length };
  });
}

/** Backfill: domains with a section that has no entryIds (a file written before flat entries) get them from one scan. True when something was filled. Mutates. */
export function ensureEntryIds(roots: KbRoots, sections: Section[]): boolean {
  const missing = new Set(sections.filter((s) => !s.entryIds).map((s) => String(s.domain)));
  if (!missing.size) return false;
  syncEntryIds(roots, sections, missing);
  return true;
}

/**
 * Single-entry writers: read the snapshot, backfill if needed, apply the moves, write. The caller holds the same lock as for its entry
 * write (commit queue, kb.exclusive), so the section line and this write land in one locked step. No-op when there is no snapshot.
 */
export function recordEntryMoves(roots: KbRoots, moves: Array<{ id: string; to: string | null }>): void {
  if (!moves.length || !existsSync(sectionsFile(roots))) return;
  const sections = readSections(roots);
  if (!sections.length) return;
  const filled = ensureEntryIds(roots, sections);
  if (placeEntryIds(sections, moves) || filled) writeSections(roots, sections); // a no-op update does not rewrite the ~1 MB snapshot
}

// ── projection (pure) ────────────────────────────────────────────────────────

/**
 * Fold section events into a section tree. This mirrors foldRegistry from
 * ledger.ts — events are the truth, the tree is derived.
 *
 * entryIds from the fold are best-effort, NOT authoritative. Folded: `sections_replaced` (copies the snapshot's entryIds) and `entry_placed`
 * (moves the id). Not folded: retire, supersede, merge, split, crystallize and history children change membership without an event that
 * names the entry (retire/merge/split rewrite `section:` lines and write the tree directly), and `section_removed` drops the section with its
 * list. Only two fallbacks call it: reorg's bootstrap when _sections.json is empty (reorg then re-reads entryIds from the lines with
 * syncEntryIds) and rebuild's other-domains fallback when the snapshot is missing or unparsable. Whatever it leaves wrong, the next sweep
 * tick's reconcileEntryIds (all domains) re-derives from the `section:` lines. So the fold is deliberately not extended per event type.
 * Sort order: every other writer (placeEntryIds, syncEntryIds, reconcileEntryIds) keeps lists sorted; the fold appends in event order (unsorted).
 */
export function foldSections(events: KbEvent[]): Section[] {
  const sections = new Map<string, Section>();
  const owner = new Map<string, string>(); // entryId → section id listing it, so a placement is O(1)

  for (const e of events) {
    switch (e.t) {
      case "section_created": {
        if (!sections.has(e.sectionId)) {
          // Create a minimal section; centroid + summary will be computed later
          sections.set(e.sectionId, {
            id: e.sectionId as SectionId,
            domain: e.domain as DomainId,
            parent: e.parent as SectionId | null,
            depth: e.parent ? (sections.get(e.parent)?.depth ?? 0) + 1 : 0,
            label: e.label as any,
            title: e.label,
            centroid: new Array(768).fill(0),
            memberCount: 0,
            childIds: [],
            entryIds: [],
            summary: "",
            summaryHash: "",
            dirty: true,
            memberCountAtLastLabel: 0,
            created: e.at as any,
            updated: e.at as any,
          });
          // Add to parent's childIds if parent exists
          if (e.parent && sections.has(e.parent)) {
            const parent = sections.get(e.parent)!;
            if (!parent.childIds.includes(e.sectionId as SectionId)) {
              parent.childIds.push(e.sectionId as SectionId);
            }
          }
        }
        break;
      }
      case "sections_replaced": {
        // A rebuild replaced the domain's whole tree: older section events for
        // the domain must not resurrect it.
        for (const [id, sec] of sections) if (String(sec.domain) === e.domain) sections.delete(id);
        for (const raw of e.sections) {
          const sec = raw as unknown as Section;
          // the snapshot carries no centroids; a bootstrap recomputes them (fillMissingCentroids)
          sections.set(String(sec.id), { ...sec, centroid: sec.centroid ?? [], ...(sec.entryIds ? { entryIds: [...sec.entryIds] } : {}) } as Section);
          for (const id of sec.entryIds ?? []) owner.set(id, String(sec.id));
        }
        break;
      }
      case "section_removed": {
        const gone = sections.get(e.sectionId);
        sections.delete(e.sectionId);
        if (gone?.parent) {
          const p = sections.get(gone.parent);
          if (p) p.childIds = p.childIds.filter((c) => c !== e.sectionId);
        }
        break;
      }
      case "section_split": {
        const section = sections.get(e.sectionId);
        if (section) {
          section.childIds = e.childIds as SectionId[];
          section.updated = e.at as any;
          section.dirty = true;
        }
        break;
      }
      case "entry_placed": {
        const section = sections.get(e.sectionId);
        if (section) {
          const prev = sections.get(owner.get(e.entryId) ?? "");
          if (prev?.entryIds) prev.entryIds = prev.entryIds.filter((id) => id !== e.entryId);
          section.entryIds = [...(section.entryIds ?? []), e.entryId];
          owner.set(e.entryId, e.sectionId);
          section.memberCount++;
          section.updated = e.at as any;
          section.dirty = true;
        }
        break;
      }
      case "section_crystallized": {
        const section = sections.get(e.sectionId);
        if (section) {
          section.memberCount = e.entryIds.length;
          section.updated = e.at as any;
          section.dirty = true;
        }
        break;
      }
    }
  }

  return Array.from(sections.values());
}

// ── helpers ──────────────────────────────────────────────────────────────────

/** Find a section by id. */
export function findSection(sections: Section[], id: SectionId): Section | null {
  return sections.find((s) => s.id === id) ?? null;
}

/** Get all child sections of a parent. */
export function getChildren(sections: Section[], parentId: SectionId): Section[] {
  return sections.filter((s) => s.parent === parentId);
}

/** Get root sections (parent === null) for a domain. */
export function getRoots(sections: Section[], domain: DomainId): Section[] {
  return sections.filter((s) => s.parent === null && s.domain === domain);
}

/** Build a parent-to-children index for fast lookups. */
export function buildParentIndex(sections: Section[]): Map<SectionId | null, Section[]> {
  const index = new Map<SectionId | null, Section[]>();
  for (const s of sections) {
    const key = s.parent;
    if (!index.has(key)) index.set(key, []);
    index.get(key)!.push(s);
  }
  return index;
}
