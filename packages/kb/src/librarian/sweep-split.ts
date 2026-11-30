/**
 * sweep-split — after the sweep places an entry, split the landing section the way a rebuild would.
 *
 * splitOneSection judges ONE section with the rebuild's split rule (repairPath: more than rules.splitAbove direct
 * entries, groups of at least minGroup, at most a few children), names the new children with the rebuild's
 * labelTree logic (labelNewSections), and persists the result. At most one section is split per call; children that
 * are themselves oversized wait for a later call (hub is 1 CPU with a 30 s watchdog). The backlog settler reuses it:
 * call it once per tick on the next oversized section (see splitDue).
 *
 * "Kept" verdicts (the rule looked and chose not to split) are stored on the section as `keptDirectCount`
 * (_sections.json): the section is not judged again until it holds 25% or 3 entries more than that count.
 *
 * Persistence order (crash safety): ledger event (sections_replaced, the journal) → _sections.json → entry
 * `section:` lines. A crash after the sections write leaves empty children (dropped by the next normalize) rather
 * than entries pointing at a section that does not exist. `section:` line = membership, _sections.json = which
 * sections exist; the ledger is not folded on the live path.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { SECTION_TREE } from "@wolfpack/engine";
import { entriesDir, ev, type KbRoots } from "../shared/index.js";
import type { Section } from "../schema/knowledge.js";
import {
  currentTreeStart, labelNewSections, loadGrouped, loadRebuildEntries, repairPath, withSectionLine,
  type Namer, type RebuildEntry,
} from "./rebuild.js";
import type { Partitioner, SplitCache } from "./llm-split.js";
import type { EntryVector } from "./route.js";
import { listEntryFiles, readEntryCached } from "./entry-cache.js";
import { placeEntryIds, syncEntryIds, readSectionIndex } from "./sections.js";
import type { SweepWriter } from "./sweep-writer.js";
import { DEFAULT_RULES, type TreeRules } from "./tree-rules.js";

/** A kept section is judged again after growing by this share of its judged size ... */
export const KEPT_REJUDGE_GROWTH = 0.25;
/** ... or by this many entries, whichever comes first. */
export const KEPT_REJUDGE_ENTRIES = 3;

/** Is a section with `direct` direct entries due for a split judgement? */
export function splitDue(sec: Pick<Section, "keptDirectCount" | "depth">, direct: number, rules: TreeRules = DEFAULT_RULES): boolean {
  if (direct <= rules.splitAbove) return false;
  if (sec.depth + 1 >= SECTION_TREE.maxDepth) return false; // the planner creates no section at depth >= maxDepth
  const kept = sec.keptDirectCount;
  if (kept === undefined) return true;
  return direct >= kept + KEPT_REJUDGE_ENTRIES || direct >= kept * (1 + KEPT_REJUDGE_GROWTH);
}

/** Entry vectors without duplicates: `extra` (this tick's landings) wins over `base` (the cache) for the same entryId. */
export function mergeVectors(base: EntryVector[], extra: EntryVector[]): EntryVector[] {
  const byId = new Map<string, EntryVector>();
  for (const v of [...base, ...extra]) byId.set(v.entryId, v);
  return [...byId.values()];
}

const COUNT_TTL_MS = 10 * 60 * 1000;
const YIELD_EVERY = 200;
const counts = new Map<string, { mtime: number; at: number; byId: Map<string, number> }>();

/** Forget the cached direct counts of a domain (after this process rewrote its entries). */
export function invalidateDirectCounts(roots: KbRoots, domain: string): void {
  counts.delete(`${roots.kbBase}|${domain}`);
}

/**
 * Direct (ungrouped) entry count per section id of a domain, read from the entry cache without loading vectors. The result is reused
 * while the entries dir mtime is unchanged (10 min at most): the sweep and the curator write entries by atomic rename, which changes
 * the dir mtime; an in-place edit of a `section:` line would not, which the TTL bounds. Yields to the event loop every 200 files.
 */
export async function directCounts(roots: KbRoots, domain: string): Promise<Map<string, number>> {
  const dir = entriesDir(roots, domain);
  const key = `${roots.kbBase}|${domain}`;
  let m = 0;
  try { m = statSync(dir).mtimeMs; } catch { /* no dir */ }
  const hit = counts.get(key);
  if (hit && hit.mtime === m && Date.now() - hit.at < COUNT_TTL_MS) return hit.byId;
  const byId = new Map<string, number>();
  const listedIdx = readSectionIndex(roots);
  if (existsSync(dir)) {
    let i = 0;
    for (const f of listEntryFiles(dir)) {
      if (++i % YIELD_EVERY === 0) await new Promise<void>((r) => setImmediate(r));
      if (f.startsWith(".")) continue;
      try {
        const e = readEntryCached(join(dir, f));
        if (!e || e.group()) continue;
        const sec = String(e.fields.section ?? "") || listedIdx.get(f.slice(0, -3)) || "";
        if (sec) byId.set(sec, (byId.get(sec) ?? 0) + 1);
      } catch { continue; }
    }
  }
  counts.set(key, { mtime: m, at: Date.now(), byId });
  return byId;
}

export interface SplitOneDeps {
  roots: KbRoots;
  writer: Pick<SweepWriter, "appendLedger" | "writeDomainSections" | "patchEntry">;
  /** The section tree of every domain; the result carries the new one. */
  sections: Section[];
  /** Vectors of the domain's entries, including any written this tick. */
  vectors: EntryVector[];
  namer: Namer;
  partitioner?: Partitioner;
  cache?: SplitCache;
  rules?: TreeRules;
  notify?: (msg: string) => void;
}

export interface SplitOneResult {
  outcome: "split" | "kept" | "skipped";
  /** Ids of the child sections created (and kept after naming). */
  created: string[];
  /** The full section tree after the call (the input array when nothing changed). */
  sections: Section[];
}

export async function splitOneSection(deps: SplitOneDeps, domain: string, sectionId: string): Promise<SplitOneResult> {
  const { roots, writer, namer, notify } = deps;
  const rules = deps.rules ?? DEFAULT_RULES;
  const skipped: SplitOneResult = { outcome: "skipped", created: [], sections: deps.sections };
  const domainsRoot = join(roots.kbBase, "domains");
  // Cheap due-check first (counts only): the full-domain reads below run only when a judgement is actually due.
  const live = deps.sections.find((s) => String(s.id) === sectionId && String(s.domain) === domain);
  if (!live || !splitDue(live, (await directCounts(roots, domain)).get(sectionId) ?? 0, rules)) return skipped;
  const grouped = loadGrouped(domainsRoot, domain);
  const all = loadRebuildEntries(domainsRoot, domain, deps.vectors, readSectionIndex(roots));
  const entries = all.filter((e) => !grouped.has(e.id)); // grouped entries follow their holder and take no part in judging
  const start = currentTreeStart(deps.sections, entries, domain);
  const sec = start?.sections.find((s) => String(s.id) === sectionId);
  if (!start || !sec) return skipped;
  // Crash recovery: a previous split wrote its children to _sections.json but died before moving the entries, so the parent has a
  // full set of children that hold nothing. Emptiness is read from the entry files (section: lines), not the vectors: an entry that
  // is not embedded yet still belongs to its child. Only when EVERY child is an empty leaf are they treated as that leftover set;
  // an empty leaf next to a populated sibling is deliberate and stays.
  const onDisk = await directCounts(roots, domain);
  const hasKids = new Set(start.sections.map((s) => String(s.parent ?? "")));
  const kids = start.sections.filter((s) => String(s.parent ?? "") === sectionId);
  const isEmptyLeaf = (s: Section) => !hasKids.has(String(s.id)) && !(onDisk.get(String(s.id)) ?? 0) && ![...start.assignment.values()].includes(String(s.id));
  const stale = new Set(kids.length && kids.every(isEmptyLeaf) ? kids.map((s) => String(s.id)) : []);
  if (stale.size) {
    start.sections = start.sections.filter((s) => !stale.has(String(s.id)));
    sec.childIds = (sec.childIds ?? []).filter((c) => !stale.has(String(c)));
    notify?.(`sweep: dropped ${stale.size} empty child section(s) of ${sectionId} left by an interrupted split`);
  }
  const direct = [...start.assignment.values()].filter((s) => s === sectionId).length;
  if (!splitDue(sec, direct, rules)) return skipped;
  if (start.sections.some((s) => !s.entryIds)) syncEntryIds(roots, start.sections, [domain]); // a tree from before flat entries

  const vec = new Map(entries.map((e) => [e.id, e.vector]));
  const byEntry = new Map<string, RebuildEntry>(entries.map((e) => [e.id, e]));
  const info = new Map(entries.map((e) => [e.id, { title: e.title, summary: e.summary }]));
  let kept = false;
  const created = await repairPath(start, sectionId, vec, domain, rules, {
    partitioner: deps.partitioner, cache: deps.cache, info, notify, maxSplits: 1,
    onKept: (id) => { if (id === sectionId) kept = true; },
  });
  for (const s of start.sections) s.entryIds ??= []; // the children repairPath just created
  let outcome: SplitOneResult["outcome"] = "split";
  let final = created;
  if (created.length) {
    const { rejected } = await labelNewSections(start, vec, byEntry, domain, sectionId, created, namer, rules, notify);
    for (const r of rejected) notify?.(`sweep split of ${sectionId}: ${r.reason}`);
    const liveIds = new Set(start.sections.map((s) => String(s.id)));
    final = created.filter((c) => liveIds.has(c));
  }
  const parent = start.sections.find((s) => String(s.id) === sectionId)!;
  if (!final.length) {
    if (!kept && !created.length) { notify?.(`sweep: no split verdict for ${sectionId} (${direct})`); return skipped; } // the rule made no verdict (e.g. depth)
    outcome = "kept"; // judged and kept whole, or every child folded back
    parent.keptDirectCount = direct;
  } else {
    delete parent.keptDirectCount;
  }

  const next = [...deps.sections.filter((s) => String(s.domain) !== domain), ...start.sections];
  if (outcome === "kept") {
    await writer.writeDomainSections(roots, domain, start.sections, { reconcile: false, fallbackOthers: next }); // no membership change: the file's entryIds stand
    return { outcome, created: [], sections: next };
  }

  // membership changes: planned entries, and grouped entries that follow a holder that moved
  const target = new Map<string, string>(start.assignment);
  for (const [g, holder] of grouped) { const s = start.assignment.get(holder); if (s) target.set(g, s); }
  const current = new Map(all.map((e) => [e.id, e.section]));
  const changed = [...target].filter(([id, s]) => current.get(id) !== s).sort(([a], [b]) => (a < b ? -1 : 1));

  const moves = changed.map(([id, to]) => ({ id, to }));
  placeEntryIds(start.sections, moves); // the ledger snapshot carries the new membership
  const snapshot = start.sections.map(({ centroid: _c, ...rest }) => rest) as unknown as Array<Record<string, unknown>>;
  await writer.appendLedger(roots, [ev.sectionsReplaced(domain, snapshot)]);
  await writer.writeDomainSections(roots, domain, start.sections, { reconcile: false, moves, fallbackOthers: next }); // file's entryIds + the planned moves
  for (const [id, section] of changed) {
    const raw = readFileSync(join(entriesDir(roots, domain), `${id}.md`), "utf-8");
    const text = withSectionLine(raw, section);
    if (text !== raw) await writer.patchEntry(roots, domain, id, text);
  }
  invalidateDirectCounts(roots, domain);
  notify?.(`sweep: split ${sectionId} (${direct}) into ${final.length} sections, ${changed.length} entries moved`);
  return { outcome, created: final, sections: next };
}
