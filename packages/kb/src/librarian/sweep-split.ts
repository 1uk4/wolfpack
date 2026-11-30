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
import { readFileSync } from "node:fs";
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

export interface SplitOneDeps {
  roots: KbRoots;
  writer: Pick<SweepWriter, "appendLedger" | "writeSections" | "patchEntry">;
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
  const grouped = loadGrouped(domainsRoot, domain);
  const all = loadRebuildEntries(domainsRoot, domain, deps.vectors);
  const entries = all.filter((e) => !grouped.has(e.id)); // grouped entries follow their holder and take no part in judging
  const start = currentTreeStart(deps.sections, entries, domain);
  const sec = start?.sections.find((s) => String(s.id) === sectionId);
  if (!start || !sec) return skipped;
  const direct = [...start.assignment.values()].filter((s) => s === sectionId).length;
  if (!splitDue(sec, direct, rules)) return skipped;

  const vec = new Map(entries.map((e) => [e.id, e.vector]));
  const byEntry = new Map<string, RebuildEntry>(entries.map((e) => [e.id, e]));
  const info = new Map(entries.map((e) => [e.id, { title: e.title, summary: e.summary }]));
  let kept = false;
  const created = await repairPath(start, sectionId, vec, domain, rules, {
    partitioner: deps.partitioner, cache: deps.cache, info, notify, maxSplits: 1,
    onKept: (id) => { if (id === sectionId) kept = true; },
  });
  let outcome: SplitOneResult["outcome"] = "split";
  let final = created;
  if (created.length) {
    const { rejected } = await labelNewSections(start, vec, byEntry, domain, sectionId, created, namer, rules, notify);
    for (const r of rejected) notify?.(`sweep split of ${sectionId}: ${r.reason}`);
    const live = new Set(start.sections.map((s) => String(s.id)));
    final = created.filter((c) => live.has(c));
  }
  const parent = start.sections.find((s) => String(s.id) === sectionId)!;
  if (!final.length) {
    if (!kept && !created.length) return skipped; // the rule made no verdict (e.g. depth)
    outcome = "kept"; // judged and kept whole, or every child folded back
    parent.keptDirectCount = direct;
  } else {
    delete parent.keptDirectCount;
  }

  const next = [...deps.sections.filter((s) => String(s.domain) !== domain), ...start.sections];
  if (outcome === "kept") {
    await writer.writeSections(roots, next);
    return { outcome, created: [], sections: next };
  }

  // membership changes: planned entries, and grouped entries that follow a holder that moved
  const target = new Map<string, string>(start.assignment);
  for (const [g, holder] of grouped) { const s = start.assignment.get(holder); if (s) target.set(g, s); }
  const current = new Map(all.map((e) => [e.id, e.section]));
  const changed = [...target].filter(([id, s]) => current.get(id) !== s).sort(([a], [b]) => (a < b ? -1 : 1));

  const snapshot = start.sections.map(({ centroid: _c, ...rest }) => rest) as unknown as Array<Record<string, unknown>>;
  await writer.appendLedger(roots, [ev.sectionsReplaced(domain, snapshot)]);
  await writer.writeSections(roots, next);
  for (const [id, section] of changed) {
    const raw = readFileSync(join(entriesDir(roots, domain), `${id}.md`), "utf-8");
    const text = withSectionLine(raw, section);
    if (text !== raw) await writer.patchEntry(roots, domain, id, text);
  }
  notify?.(`sweep: split ${sectionId} (${direct}) into ${final.length} sections, ${changed.length} entries moved`);
  return { outcome, created: final, sections: next };
}
