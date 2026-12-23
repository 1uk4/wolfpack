// split from rebuild.ts: pure move, no logic change.
import { SECTION_TREE } from "@wolfpack/engine";
import type { Section, SectionId } from "@wolfpack/kb-core/knowledge";
import { placeEntry } from "../tree/section-tree.js";
import type { EntryWithVector } from "../tree/hierarchy.js";
import { judgeSplit, type Partitioner, type SplitCache, type SplitVerdict } from "../tree/llm-split.js";
import {
  DEFAULT_RULES,
  cosine,
  rulesAtDepth,
  coverageAtDepth,
  clearlyIncoherentAsync,
  splitCoverage,
  unit,
  meanVec,
  splitThresholdFor,
  type TreeRules,
} from "../tree/tree-rules.js";
import { RebuildState, RebuildEntry, Namer, RejectedSplit } from "./rebuild-types.js";
import { Tree } from "./rebuild-tree.js";
import { type LabelPlan, labelTree } from "./rebuild-label.js";

// ── insert path: top-down placement + the local split rule ──────────────────

/**
 * The minimal insert-path repair: after an entry lands in `leafId`, apply the
 * SAME split rule the rebuild uses (tree-rules.chooseSplit) to that leaf, then
 * recursively to any section the split creates. Only the leaf, its new
 * children and the centroids on the path to the root change; every other
 * section is untouched. Returns the ids of sections created.
 *
 * Not yet done (deferred, see work-wolfpack-t800z3L): depth-weighted stability
 * (ancestors never restructure here), labelling the new children, absorb /
 * promote / collapse / branching cap on the path, and persistence.
 */
export async function repairPath(
  state: RebuildState,
  leafId: string,
  vec: Map<string, number[]>,
  domain: string,
  rules: TreeRules = DEFAULT_RULES,
  ctx: RepairContext = {},
): Promise<string[]> {
  const t = new Tree(state, vec, domain);
  const created: string[] = [];
  const queue = [leafId];
  let splits = 0;
  // The threshold scales with the domain size (the same splitThresholdFor the planner uses) when the caller gives it.
  const run = ctx.domainSize !== undefined ? { ...rules, splitAbove: splitThresholdFor(ctx.domainSize) } : rules;
  const deps = { partitioner: ctx.partitioner, cache: ctx.cache, rules: run, notify: ctx.notify };
  while (queue.length) {
    if (ctx.maxSplits !== undefined && splits >= ctx.maxSplits) break;
    const id = queue.shift()!;
    const sec = state.sections.find((s) => String(s.id) === id);
    if (!sec) continue;
    const members = t.direct(id);
    if (members.length <= run.splitAbove) continue;
    if (sec.depth + 1 >= SECTION_TREE.maxDepth) continue; // same depth rule as the planner
    const v = await judgeSplit(deps, {
      domain,
      parentTitle: sec.title,
      members: members.map((m) => ({ id: m, title: ctx.info?.get(m)?.title ?? m, summary: ctx.info?.get(m)?.summary, vector: vec.get(m)! })),
    });
    if (!v.decision) {
      ctx.onKept?.(id, members.length);
      continue;
    }
    splits++;
    const made = applySplit(t, state, sec, members, v.decision, vec);
    created.push(...made);
    queue.push(...made);
  }
  return created;
}

/** Turn a split decision into child sections of `sec` (members with label -1 stay). Returns the new section ids. */
function applySplit(
  t: Tree,
  state: RebuildState,
  sec: Section,
  members: string[],
  d: { labels: number[]; k: number; names?: string[] },
  vec: Map<string, number[]>,
): string[] {
  const made: string[] = [];
  for (let g = 0; g < d.k; g++) {
    const ids = members.filter((_, i) => d.labels[i] === g);
    const child = t.newSection(sec, ids);
    child.centroid = unit(meanVec(ids.map((e) => vec.get(e)!)));
    if (d.names?.[g]) child.title = d.names[g]; // initial title; the real label pass is deferred
    for (const e of ids) state.assignment.set(e, String(child.id));
    child.memberCount = ids.length;
    child.depth = sec.depth + 1;
    sec.childIds.push(child.id);
    made.push(String(child.id));
  }
  sec.memberCount = members.filter((_, i) => d.labels[i] < 0).length;
  return made;
}

/**
 * Ancestor repair (work-wolfpack-JuiR9G5). After an entry lands under `leafId`, walk up its ancestors (deepest first). An
 * ancestor is re-judged when its subtree grew by rules.ancestorGrowth since `ctx.judged` last recorded it (a section with no record
 * is only recorded, not judged), at most rules.ancestorMaxJudges per call. The judgement is the same judgeSplit over the ancestor's
 * DIRECT entries (the leftovers its children did not take), so a parent that piled up leftovers gets a second chance without a rebuild.
 *
 * Depth-weighted stability: near the root the bars are higher (rulesAtDepth, coverageAtDepth), so the upper levels churn less.
 * Guard: a section that is clearlyIncoherent is judged with the leaf-level bars, so a wrong upper level can still be fixed.
 * Only ancestors' direct entries are regrouped; no section is merged or removed here. Returns the ids of sections created.
 * The embedder is never called: the vectors are in `vec`, and the work is bounded (one judgeSplit per judged ancestor, cached).
 */
export async function repairAncestors(
  state: RebuildState,
  leafId: string,
  vec: Map<string, number[]>,
  domain: string,
  rules: TreeRules = DEFAULT_RULES,
  ctx: RepairContext = {},
): Promise<string[]> {
  const judged = ctx.judged;
  if (!judged) return [];
  const t = new Tree(state, vec, domain);
  const base = ctx.domainSize !== undefined ? { ...rules, splitAbove: splitThresholdFor(ctx.domainSize) } : rules;
  const created: string[] = [];
  let calls = 0;
  const byId = new Map(state.sections.map((s) => [String(s.id), s]));
  const chain: Section[] = [];
  for (
    let cur = byId.get(leafId)?.parent ? byId.get(String(byId.get(leafId)!.parent)) : undefined;
    cur;
    cur = cur.parent ? byId.get(String(cur.parent)) : undefined
  )
    chain.push(cur);
  for (const sec of chain) {
    const id = String(sec.id);
    const size = t.subtree(id).length;
    const was = judged.get(id);
    if (was === undefined) {
      judged.set(id, size);
      continue;
    }
    if (size < was * (1 + base.ancestorGrowth)) continue;
    if (calls >= base.ancestorMaxJudges || ctx.signal?.aborted) break;
    if (ctx.judgeBudget && ctx.judgeBudget.left <= 0) break; // the per-sweep cap
    if (sec.depth + 1 >= SECTION_TREE.maxDepth) continue;
    const members = t.direct(id);
    // Few direct entries: nothing to judge, but the baseline moves so growth does not pile up and fire a judgement on every later insert.
    if (members.length <= rulesAtDepth(base, sec.depth).splitAbove && members.length <= base.splitAbove) {
      judged.set(id, size);
      continue;
    }
    const mv = members.map((m) => vec.get(m)!);
    await new Promise<void>((r) => setImmediate(r)); // the k-means guard is sync work: let the event loop breathe first
    // Note: this guard only helps a section already above the base splitAbove (the size gate above); a smaller one is never judged.
    const incoherent = await clearlyIncoherentAsync(mv, members, base);
    const weighted = incoherent ? base : rulesAtDepth(base, sec.depth);
    if (members.length <= weighted.splitAbove) {
      judged.set(id, size);
      continue;
    } // too few direct entries for this depth: move the baseline
    calls++;
    if (ctx.judgeBudget) ctx.judgeBudget.left--;
    let v: SplitVerdict;
    try {
      v = await judgeSplit(
        { partitioner: ctx.partitioner, cache: ctx.cache, rules: weighted, notify: ctx.notify },
        {
          domain,
          parentTitle: sec.title,
          members: members.map((m) => ({ id: m, title: ctx.info?.get(m)?.title ?? m, summary: ctx.info?.get(m)?.summary, vector: vec.get(m)! })),
        },
      );
    } catch (e) {
      ctx.notify?.(`ancestor ${id}: judgement failed, baseline kept (${e instanceof Error ? e.message : String(e)})`);
      continue; // the baseline does not advance: the section is judged again on a later insert
    }
    judged.set(id, size);
    if (!v.decision) continue;
    if (!incoherent && splitCoverage(v.decision.labels) < coverageAtDepth(base, sec.depth)) {
      ctx.notify?.(`ancestor ${id}: split below the depth-${sec.depth} coverage bar, kept`);
      continue;
    }
    const made = applySplit(t, state, sec, members, v.decision, vec);
    created.push(...made);
    for (const c of made) created.push(...(await repairPath(state, c, vec, domain, rules, ctx)));
    for (const c of made) judged.set(c, t.subtree(c).length);
    judged.set(id, t.subtree(id).length);
  }
  return created;
}

/** What the insert path needs besides vectors: a partitioner and cache (else k-means), and titles for the proposer. */
export interface RepairContext {
  /** Entries in the domain: the split threshold is splitThresholdFor(domainSize). Without it rules.splitAbove is used. */
  domainSize?: number;
  /** Ancestor repair: subtree size of each section when it was last judged. Without it insertEntry does no ancestor repair. The caller persists it. */
  judged?: Map<string, number>;
  /** Ancestor repair: stop judging once this signal is aborted. */
  signal?: AbortSignal;
  /** Ancestor repair: judgements left for the whole sweep; repairAncestors decrements it. */
  judgeBudget?: { left: number };
  partitioner?: Partitioner;
  cache?: SplitCache;
  info?: Map<string, { title: string; summary?: string }>;
  notify?: (msg: string) => void;
  /** Stop after this many splits (children that stay oversized wait for a later call). Default: no limit. */
  maxSplits?: number;
  /** Called when the split rule judged a section and kept it whole, with its direct-entry count. */
  onKept?: (sectionId: string, direct: number) => void;
}

/**
 * Name the children a split just created, the way the rebuild does (labelTree: the namer, the "restates the parent"
 * re-ask, folding back children that cannot be named). Only the sections in `newIds` are asked; every other section
 * keeps its title. Folded-back children are removed from `state` and their entries return to the parent.
 */
export async function labelNewSections(
  state: RebuildState,
  vec: Map<string, number[]>,
  entries: Map<string, RebuildEntry>,
  domain: string,
  parentId: string,
  newIds: string[],
  namer: Namer,
  rules: TreeRules = DEFAULT_RULES,
  notify?: (m: string) => void,
): Promise<{ rejected: RejectedSplit[]; unnamed: string[] }> {
  const fresh = new Set(newIds);
  const plan: LabelPlan = {
    domain,
    state,
    rejected: [] as RejectedSplit[],
    leftovers: new Map<string, string[]>(),
    splitChildren: new Map(newIds.map((c) => [c, parentId] as [string, string])),
    unnamed: [] as string[],
    reused: new Set<string>(),
    noSubject: new Set<string>(),
    labelKept: new Set(state.sections.map((s) => String(s.id)).filter((id) => !fresh.has(id))),
    initialTitles: new Map(state.sections.filter((s) => fresh.has(String(s.id)) && s.title).map((s) => [String(s.id), s.title] as [string, string])),
  };
  const t = new Tree(state, vec, domain);
  await labelTree(plan, t, entries, namer, rules, notify);
  return { rejected: plan.rejected, unnamed: plan.unnamed };
}

/** Recompute centroid and counts for a section and its ancestors only. */
function refreshPath(state: RebuildState, fromId: string, vec: Map<string, number[]>): void {
  const t = new Tree(state, vec, "");
  let cur: Section | undefined = state.sections.find((s) => String(s.id) === fromId);
  while (cur) {
    const vs = t
      .subtree(String(cur.id))
      .map((e) => vec.get(e)!)
      .filter(Boolean);
    if (vs.length) cur.centroid = unit(meanVec(vs));
    cur.memberCount = t.direct(String(cur.id)).length;
    const pid: string | null = cur.parent ? String(cur.parent) : null;
    cur = pid ? state.sections.find((s) => String(s.id) === pid) : undefined;
  }
}

/**
 * Insert one entry the way a sweep does: descend from the roots by centroid
 * (placeEntry), land in a section, then apply repairPath to that section.
 * With no sections yet the entry founds the first root; an entry nothing is
 * close to (placeEntry "_unplaced") goes to the nearest root, as the sweep
 * would otherwise open a new section for it.
 */
export async function insertEntry(
  state: RebuildState,
  entry: RebuildEntry,
  vec: Map<string, number[]>,
  domain: string,
  rules: TreeRules = DEFAULT_RULES,
  ctx: RepairContext = {},
): Promise<string> {
  vec.set(entry.id, entry.vector);
  ctx.info?.set(entry.id, { title: entry.title, summary: entry.summary });
  const t = new Tree(state, vec, domain);
  let target: string;
  if (state.sections.length === 0) {
    const root = t.newSection(null, [entry.id]);
    target = String(root.id);
  } else {
    // direct members per section (grouped entries are not in the state's counts), for the stay-in-parent rule
    const members = new Map<string, EntryWithVector[]>();
    for (const [id, sid] of state.assignment) {
      const v = vec.get(id);
      if (!v) continue;
      if (!members.has(sid)) members.set(sid, []);
      members.get(sid)!.push({ entryId: id, sectionId: sid as SectionId, vector: v });
    }
    const placed = placeEntry(entry.vector, { kind: entry.kind ?? "fact", maturity: entry.maturity }, state.sections, entry.vector, members, undefined, {
      legacyStops: true,
    });
    if (placed.sectionId === "_unplaced") {
      const rs = state.sections.filter((s) => s.parent === null);
      target = String(rs.reduce((b, r) => (cosine(entry.vector, r.centroid) > cosine(entry.vector, b.centroid) ? r : b)).id);
    } else target = String(placed.sectionId);
  }
  state.assignment.set(entry.id, target);
  refreshPath(state, target, vec);
  await repairPath(state, target, vec, domain, rules, ctx);
  await repairAncestors(state, target, vec, domain, rules, ctx);
  refreshPath(state, target, vec);
  return target;
}
