// split from reorg.ts: pure move, no logic change.
import { join } from "node:path";
import { parseFrontmatter } from "@wolfpack/engine";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import type { Section, SectionId, DomainId } from "@wolfpack/kb-core/knowledge";
import { readSectionIndex, recordEntryMoves, writeDomainMerged } from "@wolfpack/kb-store/store";
import { readLedger, foldRegistry } from "@wolfpack/kb-store/store";
import { renderDomainDigest, renderDomainIndex } from "../produce/domains.js";
import { renderRegistry } from "@wolfpack/kb-store/store";
import { anchorIndex, groupOf, listEntryIdsIn, readEntryFileIn } from "@wolfpack/kb-store/store";

/**
 * Where a run sees each entry: this run's own moves (movedNow) first, then what _sections.json lists (primed at the start of a run and of
 * repinGroups), then a legacy `section:` line. Run state: reset when the run ends, however it ends.
 */
export let listedFallback: Map<string, string> = new Map();
/** Moves made in this run, id to section: the in-memory tree is the working store, a move never rewrites an entry file. */
export let movedNow: Map<string, string> = new Map();
export function primeListed(roots: KbRoots): void { listedFallback = new Map(readSectionIndex(roots)); movedNow = new Map(); }
export function resetRunState(): void { listedFallback = new Map(); movedNow = new Map(); }
export const secOf = (id: string, fields: Record<string, unknown>): string => movedNow.get(id) || listedFallback.get(id) || String(fields.section ?? "");
/** Write this run's moves to _sections.json (for callers outside a persistDomains run) and forget them. */
export function flushEntryMoves(roots: KbRoots): void {
  recordEntryMoves(roots, [...movedNow].map(([id, to]) => ({ id, to })));
  movedNow = new Map();
}

export function mkSectionId(domain: string): SectionId {
  const chars = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let tail = "";
  for (let i = 0; i < 6; i++) tail += chars[Math.floor(Math.random() * chars.length)];
  return `sec-${domain}-${tail}` as unknown as SectionId;
}

/**
 * Move an entry to a section IN MEMORY (movedNow). No entry file is written: membership lives in _sections.json, which persistDomains
 * (or flushEntryMoves) writes from these moves. No-op if the file is missing or if `dryRun` is set.
 */
export function writeEntrySection(
  eDir: string,
  entryId: string,
  sectionId: SectionId | string,
  dryRun?: boolean,
): boolean {
  if (dryRun) return false;
  if (readEntryFileIn(eDir, entryId) === null) return false;
  movedNow.set(entryId, String(sectionId));
  return true;
}

/**
 * Scan an entries/ directory for files whose frontmatter `section:` field
 * matches `sectionId`. Returns the entry ids (filename without .md).
 *
 * Used as the ground-truth check before deleting a section: the in-memory
 * `memberCount` can lie (stale after mutations), but the disk never lies.
 */
export function entriesPointingAt(eDir: string, sectionId: SectionId | string): string[] {
  const matches: string[] = [];
  for (const id of listEntryIdsIn(eDir)) {
    const raw = readEntryFileIn(eDir, id);
    if (raw === null) continue;
    const { fields } = parseFrontmatter(raw);
    if (secOf(id, fields) === String(sectionId)) {
      matches.push(id);
    }
  }
  return matches;
}

/**
 * Put every grouped entry in its holder's section (the entry anchored by its
 * `group:` key), so the group stays together whatever the tree did. Returns the
 * ids repinned. No-op under `dryRun`.
 */
export function repinGroups(roots: KbRoots, domains: string[], dryRun?: boolean): string[] {
  const moved: string[] = [];
  if (dryRun) return moved;
  primeListed(roots);
  for (const domain of domains) {
    const eDir = join(roots.kbBase, "domains", domain, "entries");
    const { byKey, grouped } = anchorIndex(roots, domain);
    for (const id of grouped) {
      const mine = readEntryFileIn(eDir, id);
      if (mine === null) continue;
      const key = groupOf(mine);
      const holder = key ? byKey.get(key) : undefined;
      if (!holder || holder === id) continue;
      const holderRaw = readEntryFileIn(eDir, holder);
      if (holderRaw === null) continue;
      const section = secOf(holder, parseFrontmatter(holderRaw).fields);
      if (!section) continue;
      const have = secOf(id, parseFrontmatter(mine).fields);
      if (have === section) continue;
      writeEntrySection(eDir, id, section);
      moved.push(id);
    }
  }
  try {
    flushEntryMoves(roots);
  } finally {
    resetRunState();
  }
  return moved;
}

/**
 * Scan an entries/ directory and return a map of sectionId -> count of
 * entry files whose frontmatter points at that section.
 */
/** Exported for tests. */
export function readSectionCounts(eDir: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const id of listEntryIdsIn(eDir)) {
    const raw = readEntryFileIn(eDir, id);
    if (raw === null) continue;
    // A grouped entry follows its holder; it is not a member of the section's tree.
    if (groupOf(raw)) continue;
    const { fields } = parseFrontmatter(raw);
    const sec = secOf(id, fields);
    if (sec) counts.set(sec, (counts.get(sec) ?? 0) + 1);
  }
  return counts;
}

/**
 * Set every domain section's memberCount to the actual count on disk. Used
 * after mutations so section.memberCount matches entry.frontmatter.section.
 */
export function reconcileMemberCounts(
  sections: Section[],
  domain: string,
  eDir: string,
): void {
  const counts = readSectionCounts(eDir);
  for (const sec of sections.filter((s) => s.domain === domain)) {
    sec.memberCount = counts.get(sec.id as string) ?? 0;
  }
}

/**
 * True if any entry file in `eDir` has `section: <sectionId>` in its
 * frontmatter. Uses a text match (not a parse) because it's cheap and
 * fine for the collapse passes.
 */
export function sectionHasEntriesOnDisk(eDir: string, sectionId: SectionId | string): boolean {
  for (const id of listEntryIdsIn(eDir)) {
    const raw = readEntryFileIn(eDir, id);
    if (raw === null) continue;
    if (secOf(id, parseFrontmatter(raw).fields) === String(sectionId)) return true;
  }
  return false;
}

/**
 * Create a new Section with the structural boilerplate filled in. Avoids
 * 3 copies of the full Section literal spread across rebuild post-split and
 * incremental branching-factor control. All sections are born `dirty: true`
 * so the next label pass picks them up.
 */
export function mkChildSection(args: {
  id: SectionId;
  domain: string;
  parent: SectionId | null;
  depth: number;
  centroid: number[];
  memberCount: number;
  childIds?: SectionId[];
}): Section {
  const today = new Date().toISOString().split("T")[0];
  return {
    id: args.id,
    domain: args.domain as DomainId,
    parent: args.parent,
    depth: args.depth,
    label: args.id.slice(-7) as any,
    title: "",
    centroid: args.centroid,
    memberCount: args.memberCount,
    childIds: args.childIds ?? [],
    summary: "",
    summaryHash: "",
    dirty: true,
    memberCountAtLastLabel: 0,
    created: today as any,
    updated: today as any } as Section;
}

/**
 * Re-fold the ledger into the registry file. No-op if `dryRun`.
 */
export function rerenderRegistry(roots: KbRoots, dryRun?: boolean): void {
  if (dryRun) return;
  const freshLog = readLedger(roots);
  renderRegistry(roots, foldRegistry(freshLog));
}

/**
 * Write sections.json and re-render per-domain digest + index. No-op if
 * `dryRun`. Called from both rebuild (early return) and incremental (bottom).
 */
/** Exported for tests. */
export function persistDomains(
  roots: KbRoots,
  sections: Section[],
  domains: string[],
  dryRun?: boolean,
): void {
  if (dryRun) return;
  // The snapshot holds every domain. Replace only the domains this run
  // worked on, so a stale in-memory copy of another domain never overwrites
  // that domain's current tree.
  // The file as it is now is the base for membership (a commit that landed after this run read the tree is listed there); the run's own moves
  // (movedNow) go on top. Merged write rather than a whole-tree overwrite: not every caller is proven to hold the writer lock for the whole run
  // (a rebuild plans outside it), and the merge costs nothing when it does.
  for (const domain of new Set(domains)) {
    const mine = sections.filter((s) => String(s.domain) === domain);
    const ids = new Set(mine.map((s) => String(s.id)));
    const moves = [...movedNow].filter(([, to]) => ids.has(to)).map(([id, to]) => ({ id, to }));
    writeDomainMerged(roots, domain, mine, { reconcile: true, moves, fallbackOthers: sections });
  }
  movedNow = new Map(); // persisted
  for (const domain of domains) {
    renderDomainDigest(roots, domain);
    renderDomainIndex(roots, domain);
  }
}

