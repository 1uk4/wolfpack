/**
 * sweep-unplaced — an idle tick places a few existing entries that no section lists (and that carry no legacy section: line).
 * Same routing as a new entry (placeEntry descent over the domain's tree, cached vectors only); an entry with no vector is skipped, one the
 * descent cannot place is set aside for 10 minutes, then tried again. Bounded per tick; a settled KB costs one membership pass per domain.
 */
import { existsSync } from "node:fs";
import type { KbRoots } from "../shared/index.js";
import { entriesDir } from "../shared/index.js";
import type { Section } from "../schema/knowledge.js";
import { membershipOf, sectionIndexOf } from "./sections.js";
import { placeEntry } from "./section-tree.js";
import { computeCentroid, type EntryWithVector } from "./hierarchy.js";
import type { EntryVector } from "./route.js";
import type { SweepWriter } from "./sweep-writer.js";

export const UNPLACED_PER_TICK = 5;
const UNROUTABLE_TTL_MS = 10 * 60_000;
/** Entries the descent could not place, by kb|domain/id → when (per process): they must not use up every tick's attempts. */
const unroutable = new Map<string, number>();

export interface PlaceUnplacedDeps {
  roots: KbRoots;
  sections: Section[];
  loadEntryVectors: () => Promise<EntryVector[]>;
  writer: Pick<SweepWriter, "writeSectionsMerged" | "gitCommit">;
  notify?: (msg: string) => void;
  limit?: number;
}

/** Returns the moves made (entry id → section id). Mutates `sections` (the writer's merged write does). */
export async function placeUnplaced(deps: PlaceUnplacedDeps): Promise<Array<{ id: string; to: string }>> {
  const { roots, sections, writer } = deps;
  const limit = deps.limit ?? UNPLACED_PER_TICK;
  const domains = [...new Set(sections.map((s) => String(s.domain)))].sort().filter((d) => existsSync(entriesDir(roots, d)));
  const todo: Array<{ domain: string; id: string }> = [];
  for (const domain of domains) {
    for (const id of membershipOf(roots, domain).unplaced) todo.push({ domain, id }); // all of them: vectorless ones are skipped for free below
  }
  if (!todo.length) return [];
  const vectors = await deps.loadEntryVectors();
  const byId = new Map(vectors.map((v) => [`${v.domain}/${v.entryId}`, v]));
  const listedIn = sectionIndexOf(sections);
  const diskCache = new Map<string, Map<string, string>>();
  const onDiskOf = (d: string) => diskCache.get(d) ?? (diskCache.set(d, membershipOf(roots, d).map), diskCache.get(d)!);
  const moves: Array<{ id: string; to: string }> = [];
  const now = Date.now();
  let attempts = 0;
  for (const { domain, id } of todo) {
    if (moves.length >= limit || attempts >= limit * 4) break;
    const v = byId.get(`${domain}/${id}`);
    if (!v) continue; // no vector yet: costs nothing, and is picked up on the tick its vector appears
    const key = `${roots.kbBase}|${domain}/${id}`;
    if (now - (unroutable.get(key) ?? -Infinity) < UNROUTABLE_TTL_MS) continue; // the descent just refused it: not again for a while
    attempts++;
    const onDisk = onDiskOf(domain);
    const members = new Map<string, EntryWithVector[]>();
    const domainVectors = vectors.filter((e) => e.domain === domain);
    for (const e of domainVectors) {
      const sec = listedIn.get(e.entryId) ?? onDisk.get(e.entryId);
      if (!sec) continue;
      if (!members.has(sec)) members.set(sec, []);
      members.get(sec)!.push({ entryId: e.entryId, sectionId: sec as never, vector: e.vector });
    }
    const domainSections = sections.filter((s) => String(s.domain) === domain);
    const decision = placeEntry(v.vector, {}, domainSections, computeCentroid(domainVectors.map((e) => e.vector)), members);
    if (decision.sectionId === "_unplaced") { unroutable.set(key, now); continue; }
    moves.push({ id, to: String(decision.sectionId) });
  }
  if (!moves.length) return [];
  await writer.writeSectionsMerged(roots, sections, new Set(), moves);
  await writer.gitCommit(roots, `sweep: placed ${moves.length} unplaced entr${moves.length === 1 ? "y" : "ies"}`);
  deps.notify?.(`sweep: idle tick placed ${moves.length} unplaced entr${moves.length === 1 ? "y" : "ies"}`);
  return moves;
}

