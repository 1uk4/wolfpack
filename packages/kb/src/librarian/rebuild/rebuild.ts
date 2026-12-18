/**
 * rebuild — the development-baseline rebuild of one domain's section tree,
 * done entirely in memory on a RebuildState {sections, assignment}. No phase
 * reads or writes entry frontmatter; the one write is commitRebuild at the
 * end (journalled: entries then sections, recoverable after a crash).
 *
 * Flow (top-down, the same gated rule the insert path uses): the CURRENT tree (`start`, the
 * default: top sections hardly ever change) or ONE root holding every entry (from scratch) → level by level, misplacement refinement among the sections that exist
 * (anywhere in the domain, every move listed), then each section above splitAbove is judged once by
 * judgeSplit (llm-split.ts: an LLM proposes 2-5 categories plus "doesn't fit", the vectors validate
 * them and may drop members or categories; k-means only when the LLM call fails; leftovers stay in the
 * parent; no coherent grouping → the section stays whole, even above the soft range) → seeded branching cap
 * (its wrappers are labelled and judged like split children) →
 * id continuity with the old tree → ONE top-down, sibling-aware label pass that re-asks, then
 * folds back, a split child whose label restates the parent. Grouped (`group:`) entries take no part:
 * they are added at their holder's section once the tree is final.
 *
 * It is a baseline tool: inserts must keep the tree right on their own, so
 * nothing here runs from the sweep.
 */
import { SECTION_TREE } from "@wolfpack/engine";
import type { Section, SectionId } from "../../schema/knowledge.js";
import { judgeSplit, memorySplitCache, type Partitioner, type SplitCache, type SplitVerdict } from "../tree/llm-split.js";
import { type SectionMember } from "../sweep/summarize.js";
import {
  DEFAULT_RULES, cosine, findMisplaced as findMisplacedAll, restatesParent, splitThresholdFor,
  type TreeRules } from "../tree/tree-rules.js";

import { RebuildEntry, RebuildState, RebuildMove, Namer, RebuildPlan } from "./rebuild-types.js";
export { commitRebuild, recoverRebuild, withSectionLine, rebuildJournalFile, rebuildOldValuesFile, sectionsBackupFile, listRebuildTemps, listRebuildBackups, restoreRebuild, collapseGuardFires, type CommitHooks } from "../../store/index.js";
export { RebuildEntry, RebuildState, RebuildMove, CrossMove, RejectedSplit, NamerContext, Namer, RebuildFold, RebuildPlan, engineNamer } from "./rebuild-types.js";
import { Tree } from "./rebuild-tree.js";

export { renderProposal, loadRebuildEntries, loadGrouped, currentTreeStart, listEntryIds, fillMissingCentroids } from "./rebuild-io.js";
export { repairPath, repairAncestors, RepairContext, labelNewSections, insertEntry } from "./rebuild-insert.js";
// ── the plan ─────────────────────────────────────────────────────────────────

export interface PlanOptions {
  domain: string;
  entries: RebuildEntry[];
  namer: Namer;
  rules?: TreeRules;
  notify?: (msg: string) => void;
  /**
   * Start from this tree (its sections stay; only sections above splitAbove are judged) instead of one root
   * holding every entry. The kb rebuild default is the current tree. Entries missing from `assignment` go to
   * the nearest leaf.
   */
  start?: RebuildState;
  /** Grouped entry → holder entry. They take no part in clustering; they are pinned to the holder's section. */
  grouped?: Map<string, string>;
  /** Apply refinement moves into another top-level section too (default: list them for approval). */
  applyCrossMoves?: boolean;
  /** Apply only these cross-section moves (by entry id); every other one stays listed as needing approval. */
  approvedCrossMoves?: string[];
  /** Proposes a split for an oversized section (an LLM); vectors validate it. Without one, or if it fails, k-means decides. */
  partitioner?: Partitioner;
  /** Caches proposals by member set (default: in memory for this plan). */
  splitCache?: SplitCache;
  /** Also run k-means beside the LLM partition, for the proposal. */
  diagnostics?: boolean;
  /** The domain's current sections: new sections matching one by member overlap keep its id, title and summary. */
  oldSections?: Section[];
}

/**
 * Misplacement refinement on the sections that exist now (may move an entry anywhere in the domain; every
 * move is listed). A move may not leave a leaf below minGroup; leftovers are never moved. A split parent
 * left with a single split child by moves folds that child back into it.
 */
function refine(plan: RebuildPlan, t: Tree, byEntry: Map<string, RebuildEntry>, exempt: Set<string>, rules: TreeRules, applyCross: boolean, approved: Set<string>): void {
  const st = plan.state;
  if (st.sections.length < 2) return;
  const items = [...byEntry.values()].map((e) => ({ id: e.id, vec: e.vector, section: st.assignment.get(e.id)! }));
  const size = new Map<string, number>();
  for (const i of items) size.set(i.section, (size.get(i.section) ?? 0) + 1);
  // Moves apply only inside the same top-level section (top sections hardly ever change). A better target under
  // another top-level section is listed for approval instead (unless applyCross).
  const sameRoot = (from: string, to: string) => applyCross || t.rootOf(from) === t.rootOf(to);
  // A rebuild moves an entry only on a clear gap (moveMargin, wider than the sweep's misplacedMargin) and .
  const marginRules = { ...rules, misplacedMargin: rules.moveMargin };
  const findMisplacedWithMargin = (its: typeof items, canMove?: (from: string, to: string) => boolean) =>
    findMisplacedAll(its, marginRules, canMove);
  // Individually approved ids (approvedCrossMoves) are applied; every other cross-section move stays listed.
  const approvedMoves: Array<ReturnType<typeof findMisplacedAll>[number] & { crossApproved?: boolean }> = [];
  if (!applyCross) {
    const inside = new Set(findMisplacedWithMargin(items, sameRoot).map((m) => m.id));
    for (const m of findMisplacedWithMargin(items)) {
      if (exempt.has(m.id) || inside.has(m.id) || t.rootOf(m.from) === t.rootOf(m.to)) continue;
      if (approved.has(m.id)) { approvedMoves.push({ ...m, crossApproved: true }); continue; }
      if (!plan.crossMoves.some((c) => c.id === m.id)) plan.crossMoves.push({ ...m, title: byEntry.get(m.id)!.title });
    }
  }
  for (const m of [...findMisplacedWithMargin(items, sameRoot), ...approvedMoves]) {
    if (exempt.has(m.id)) continue;
    const isLeaf = !t.kids(m.from).length;
    if (isLeaf && (size.get(m.from) ?? 0) - 1 < rules.minGroup) {
      if ((m as { crossApproved?: boolean }).crossApproved && !plan.blockedApprovals.some((b) => b.id === m.id)) plan.blockedApprovals.push({ id: m.id, from: m.from });
      continue;
    }
    st.assignment.set(m.id, m.to);
    size.set(m.from, (size.get(m.from) ?? 0) - 1);
    size.set(m.to, (size.get(m.to) ?? 0) + 1);
    plan.moves.push({ ...m, title: byEntry.get(m.id)!.title });
  }
  t.normalize();
  // fold a lone split child back into its parent
  for (const parent of st.sections.map((x) => String(x.id))) {
    const kids = [...plan.splitChildren].filter(([, p]) => p === parent).map(([c]) => c).filter((c) => st.sections.some((x) => String(x.id) === c));
    if (kids.length === 1) {
      for (const id of t.descendantIds(kids[0])) {
        for (const [e, sid] of st.assignment) if (sid === id) st.assignment.set(e, parent);
        t.remove(id);
        plan.splitChildren.delete(id);
      }
      t.normalize();
    }
  }
}

/** Proposal lines for one judged section: who proposed the grouping, per-category coherence, doesn't-fit, k-means. */
function verdictNotes(v: SplitVerdict, byEntry: Map<string, RebuildEntry>): string[] {
  const out: string[] = [];
  if (v.source === "llm") {
    out.push(`grouping proposed by the LLM${v.cached ? " (cached)" : ""}; vectors validated it`);
    for (const c of v.categories ?? []) {
      out.push(`  - "${c.name}": ${c.size} proposed, ${c.coherent} coherent (${Math.round(c.share * 100)}%) → ${c.kept ? (c.why === "partial" ? "kept (partial)" : "kept") : `dropped (${c.why})`}`);
    }
    if (v.joined) out.push(`  - joined ${v.joined} leftover${v.joined === 1 ? "" : "s"} to their closest group`);
    if (v.doesntFit?.length) out.push(`  - doesn't fit${v.joined ? " (before joins)" : ""}: ${v.doesntFit.map((i) => byEntry.get(i)?.title ?? i).join("; ")}`);
    if (!v.decision && v.reason) out.push(`  → no split: ${v.reason}`);
  } else if (v.source === "kmeans") {
    out.push(`grouping from k-means${v.fallbackReason ? ` (the LLM proposal failed: ${v.fallbackReason})` : ""}`);
  }
  if (v.kmeans && v.source === "llm") {
    out.push("k-means diagnostic: " + ("split" in v.kmeans ? `no split (${v.kmeans.reason})` : `k=${v.kmeans.k}, p=${v.kmeans.p.toFixed(3)}, stability=${v.kmeans.stability.toFixed(2)}, ${v.kmeans.leftovers.length} leftover`));
  }
  if (v.kmeansSkipped && v.source === "llm") out.push(v.kmeansSkipped);
  return out;
}

export async function planRebuild(opts: PlanOptions): Promise<RebuildPlan> {
  const { domain, namer, notify } = opts;
  // Grouped entries (with a holder in the plan) are not clustered, counted or judged; they are pinned at the end.
  const holderIds = new Set(opts.entries.map((e) => e.id));
  const grouped = new Map([...(opts.grouped ?? new Map())].filter(([g, h]) => holderIds.has(h) && !(opts.grouped ?? new Map()).has(h) && g !== h));
  const entries = opts.entries.filter((e) => !grouped.has(e.id)).sort((a, b) => (a.id < b.id ? -1 : 1));
  // The split threshold scales with the domain size unless the caller passes its own rules.
  const rules = opts.rules ?? { ...DEFAULT_RULES, splitAbove: splitThresholdFor(entries.length) };
  const oldDomain = (opts.oldSections ?? []).filter((s) => String(s.domain) === domain);
  const plan: RebuildPlan = {
    domain, entries, state: { sections: [], assignment: new Map() }, dissolved: [], folds: [],
    moves: [], crossMoves: [], unmatchedApprovals: [], blockedApprovals: [], rejected: [], leftovers: new Map(), splitChildren: new Map(), unnamed: [],
    grouped, reused: new Set(), labelKept: new Set(), noSubject: new Set(), judged: [], initialTitles: new Map(),
    from: opts.start ? "current" : "scratch",
    oldSectionCount: opts.oldSections ? oldDomain.length : undefined };
  if (entries.length === 0) return plan;
  const byEntry = new Map(entries.map((e) => [e.id, e]));
  const vec = new Map(entries.map((e) => [e.id, e.vector]));

  // 1. Start: the given tree (`start`, e.g. the current roots) or ONE root holding every entry.
  //    There is no bottom-up clustering: structure only ever comes from the gated split below,
  //    the same rule the insert path (repairPath) applies.
  let state: RebuildState;
  if (opts.start) {
    state = { sections: structuredClone(opts.start.sections), assignment: new Map(opts.start.assignment) };
  } else {
    state = { sections: [], assignment: new Map() };
  }
  plan.state = state;
  const t = new Tree(state, vec, domain, new Set(grouped.keys()));
  if (state.sections.length === 0) {
    plan.from = "scratch";
    const root = t.newSection(null, entries.map((e) => e.id));
    for (const e of entries) state.assignment.set(e.id, String(root.id));
  }
  t.normalize(); // centroids from the members that are assigned (drops sections left empty)
  for (const e of entries) if (!state.assignment.has(e.id)) {
    const rs = state.sections.filter((s) => !s.childIds.length);
    state.assignment.set(e.id, String(rs.reduce((b, l) => (cosine(e.vector, l.centroid) > cosine(e.vector, b.centroid) ? l : b)).id));
  }
  t.normalize();

  // 2. Level by level: refine placement among the sections that exist, then judge each
  //    not-yet-judged section once. Sections with no stable substructure stay whole.
  const approvedSet = new Set(opts.approvedCrossMoves ?? []);
  const judgeDeps = { partitioner: opts.partitioner, cache: opts.splitCache ?? memorySplitCache(), rules, diagnostics: opts.diagnostics, notify };
  const judged = new Set<string>();
  const exempt = new Set<string>(); // leftovers: flagged as fitting nowhere, never "moved" by refinement
  for (let level = 0; level < 32; level++) {
    refine(plan, t, byEntry, exempt, rules, !!opts.applyCrossMoves, approvedSet);
    const todo = state.sections.filter((s) => !judged.has(String(s.id))).sort((a, b) => a.depth - b.depth || (String(a.id) < String(b.id) ? -1 : 1));
    if (!todo.length) break;
    for (const sec of todo) {
      const id = String(sec.id);
      judged.add(id);
      await new Promise<void>((r) => setImmediate(r)); // a fast-failing engine must not starve the host's event loop
      const members = t.direct(id);
      if (members.length <= rules.splitAbove) { plan.judged.push({ id, n: members.length, outcome: "below-threshold" }); continue; }
      // Roots are depth 0 and route.ts descends only while depth < maxDepth: a child at depth >= maxDepth is never created.
      if (sec.depth + 1 >= SECTION_TREE.maxDepth) { plan.judged.push({ id, n: members.length, outcome: "max-depth" }); continue; }
      const verdict = await judgeSplit(judgeDeps, {
        domain, parentTitle: sec.title,
        members: members.map((m) => ({ id: m, title: byEntry.get(m)!.title, summary: byEntry.get(m)!.summary, vector: vec.get(m)! })) });
      const notes = verdictNotes(verdict, byEntry);
      if (!verdict.decision) {
        plan.rejected.push({ sectionId: id, n: members.length, reason: verdict.reason ?? "no-split", detail: verdict.kmeans && "detail" in verdict.kmeans ? verdict.kmeans.detail : undefined });
        plan.judged.push({ id, n: members.length, outcome: "kept", source: verdict.source, fallbackReason: verdict.fallbackReason, cached: verdict.cached, notes });
        continue;
      }
      const d = verdict.decision;
      plan.judged.push({ id, n: members.length, outcome: "split", source: verdict.source, fallbackReason: verdict.fallbackReason, cached: verdict.cached, notes });
      for (let g = 0; g < d.k; g++) {
        const ids = members.filter((_, i) => d.labels[i] === g);
        const child = t.newSection(sec, ids);
        for (const e of ids) state.assignment.set(e, String(child.id));
        plan.splitChildren.set(String(child.id), id);
        if (d.names?.[g]) plan.initialTitles.set(String(child.id), d.names[g]);
      }
      const left = members.filter((_, i) => d.labels[i] < 0);
      if (left.length) { plan.leftovers.set(id, [...(plan.leftovers.get(id) ?? []), ...left]); for (const e of left) exempt.add(e); }
      t.normalize();
      notify?.(`split ${id} (${members.length}) into ${d.k} groups, ${left.length} leftover`);
    }
  }
  // One line per moved entry (first section it left → section it ended in). Refinement runs BEFORE the split judgement, so a
  // moved entry can then be judged a leftover of its new section: it is listed once, under moves (staysInParent), and is
  // removed from that section's leftover list. An entry is never in both lists.
  const firstFrom = new Map<string, RebuildMove>();
  for (const m of plan.moves) { const f = firstFrom.get(m.id); if (!f) firstFrom.set(m.id, { ...m }); else { f.to = m.to; f.better = m.better; } }
  plan.moves = [...firstFrom.values()].filter((m) => m.from !== m.to);
  for (const m of plan.moves) {
    const dest = state.assignment.get(m.id);
    if (dest) m.to = dest;
    if (dest && plan.leftovers.get(dest)?.includes(m.id)) m.staysInParent = true;
  }
  for (const [sid, ids] of [...plan.leftovers]) {
    const rest = ids.filter((id) => !firstFrom.has(id));
    if (rest.length) plan.leftovers.set(sid, rest); else plan.leftovers.delete(sid);
  }
  plan.moves.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const id of approvedSet) if (!plan.moves.some((m) => m.id === id && m.crossApproved) && !plan.blockedApprovals.some((b) => b.id === id)) plan.unmatchedApprovals.push(id);
  plan.unmatchedApprovals.sort();
  plan.crossMoves.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  notify?.(`top-down build: ${state.sections.length} sections, refinement moved ${plan.moves.length} entries`);

  // 3. width: no wrapper sections. A parent with more than hardMaxChildren child sections undoes its smallest
  //    split child (members return to the parent as direct entries) until it fits; wider than maxChildrenPerSection is only noted.
  for (let guard = 0; guard < 1000; guard++) {
    const wide = state.sections.find((s) => t.kids(String(s.id)).length > SECTION_TREE.hardMaxChildren && t.kids(String(s.id)).some((k) => plan.splitChildren.has(String(k.id))));
    if (!wide) break;
    const pick = t.kids(String(wide.id)).filter((k) => plan.splitChildren.has(String(k.id)))
      .sort((a, b) => t.subtree(String(a.id)).length - t.subtree(String(b.id)).length || (String(a.id) < String(b.id) ? -1 : 1))[0];
    foldBack(plan, t, wide, pick);
    plan.rejected.push({ sectionId: String(wide.id), n: t.subtree(String(wide.id)).length, reason: "too-wide", detail: { children: t.kids(String(wide.id)).length + 1 } });
    t.normalize();
  }
  for (const s of state.sections) {
    const w = t.kids(String(s.id)).length;
    if (w > SECTION_TREE.maxChildrenPerSection) notify?.(`${s.id} has ${w} child sections (soft limit ${SECTION_TREE.maxChildrenPerSection})`);
  }

  // 4. id continuity: sections matching an old one by member overlap keep its id, title and summary
  if (opts.oldSections) reuseOldSections(plan, t, opts.oldSections, entries, rules);

  // 5. one top-down, sibling-aware label pass (new sections only; may reject splits)
  await labelTree(plan, t, byEntry, namer, rules, notify);

  // 6. grouped entries follow their holder (not counted, not clustered)
  for (const [g, h] of plan.grouped) {
    const sec = state.assignment.get(h);
    if (sec) state.assignment.set(g, sec);
  }
  t.normalize();

  // 7. top-level shape (a rebuild from the current tree only: a from-scratch build makes its own single root)
  if (opts.start) shapeTopLevel(plan, t, rules);
  else dissolveLoneRoot(plan, t, rules);
  return plan;
}

/**
 * Top-level shape. Rule 1: a lone root with section children is dissolved (children become roots; its own entries move to the
 * nearest promoted leaf). Rule 2: a top-level section under minTopLevel entries folds under the nearest top-level section that
 * has at least that many, when the centroid cosine reaches foldFloor (largest first; one pass; a fold never pushes a
 * subtree past the depth limit).
 */
function shapeTopLevel(plan: RebuildPlan, t: Tree, rules: TreeRules): void {
  const st = plan.state;
  const roots = () => st.sections.filter((s) => s.parent === null);
  dissolveLoneRoot(plan, t, rules);
  const size = (id: string) => t.subtree(id).length;
  const height = (id: string): number => 1 + Math.max(0, ...t.kids(id).map((k) => height(String(k.id))));
  // Candidates: every section at any depth whose subtree holds >= minTopLevel entries. Sizes and centroids are
  // snapshotted before the pass (not recomputed after a fold); depth and path are read live from the parent pointers.
  const bigAll = st.sections.filter((s) => size(String(s.id)) >= rules.minTopLevel);
  const byId = new Map(st.sections.map((s) => [String(s.id), s] as const));
  const depthOf = (s: Section): number => { let d = 0; for (let c = s; c.parent && d < 64; d++) c = byId.get(String(c.parent))!; return d; };
  const pathOf = (s: Section): string[] => { const out: string[] = []; for (let c: Section | undefined = s; c && out.length < 64; c = c.parent ? byId.get(String(c.parent)) : undefined) out.unshift(c.title); return out; };
  const small = roots().filter((r) => size(String(r.id)) < rules.minTopLevel)
    .sort((a, b) => size(String(b.id)) - size(String(a.id)) || (String(a.id) < String(b.id) ? -1 : 1));
  for (const sm of small) {
    const own = new Set(t.descendantIds(String(sm.id)));
    const ranked = bigAll.filter((b) => !own.has(String(b.id)))
      .map((b) => ({ b, c: cosine(sm.centroid, b.centroid) }))
      .sort((x, y) => y.c - x.c || (String(x.b.id) < String(y.b.id) ? -1 : 1));
    const h = height(String(sm.id));
    // Depth is 1-based here: target at depth dt, folded subtree of height h, deepest node at dt+h, so the limit reads dt+1+h <= maxDepth.
    // Several small sections folding into one target can push it past splitAbove; accepted, the target was already judged.
    const pick = ranked.find((r) => r.c >= rules.foldFloor && depthOf(r.b) + 1 + h <= SECTION_TREE.maxDepth);
    if (!pick) continue;
    sm.parent = pick.b.id;
    plan.folds.push({ id: String(sm.id), title: sm.title, into: String(pick.b.id), intoTitle: pick.b.title, intoPath: pathOf(pick.b), cos: pick.c });
  }
  if (plan.folds.length) { t.normalize(); dissolveLoneRoot(plan, t, rules); } // a fold can leave one top section
}

/** A lone root with section children is dissolved (also after a fold or in a from-scratch plan); its direct entries and leftovers go to the nearest promoted leaf. */
function dissolveLoneRoot(plan: RebuildPlan, t: Tree, rules: TreeRules): void {
  const st = plan.state;
  const roots = () => st.sections.filter((s) => s.parent === null);
  if (rules.dissolveEmptyRoot && roots().length === 1) {
    const r = roots()[0];
    const kids = t.kids(String(r.id));
    if (kids.length) {
      const rid = String(r.id);
      const own = [...st.assignment].filter(([, sid]) => sid === rid).map(([e]) => e);
      for (const k of kids) k.parent = null;
      t.remove(rid);
      // the root's own entries go to the nearest promoted leaf (same nearest-centroid placement as step 1)
      if (own.length) {
        const leaves = st.sections.filter((s) => !st.sections.some((c) => c.parent === s.id));
        for (const e of own) {
          const v = t.vec.get(e);
          const best = v ? leaves.reduce((b, l) => (cosine(v, l.centroid) > cosine(v, b.centroid) ? l : b)) : leaves[0];
          st.assignment.set(e, String(best.id));
        }
      }
      plan.leftovers.delete(rid);
      plan.dissolved.push(String(r.id));
      plan.reused.delete(String(r.id));
      plan.labelKept.delete(String(r.id));
      t.normalize();
    }
  }
}

/** Members of a section removed from the tree go back to `parent` as direct entries. */
function foldBack(plan: LabelPlan, t: Tree, parent: Section, k: Section): void {
  for (const id of t.descendantIds(String(k.id))) {
    for (const [e, s] of plan.state.assignment) if (s === id) plan.state.assignment.set(e, String(parent.id));
    t.remove(id);
    plan.splitChildren.delete(id);
    plan.reused.delete(id);
    plan.labelKept.delete(id);
    plan.noSubject.delete(id);
  }
}

/** Only for sections that already exist (reused): a new section without a real name is not split off. */
function fallbackTitle(m: SectionMember[]): string {
  return m.slice(0, 3).map((x) => {
    const s = x.title.split(":")[0].split("—")[0].trim();
    return s.length > 40 ? s.slice(0, 37) + "..." : s;
  }).join(", ");
}

/** Id continuity: match new sections to old ones by member overlap (Jaccard >= reuseJaccard), one to one, greedily by best overlap. */
function reuseOldSections(plan: RebuildPlan, t: Tree, oldSections: Section[], entries: RebuildEntry[], rules: TreeRules): void {
  const old = oldSections.filter((s) => String(s.domain) === plan.domain);
  if (!old.length) return;
  const direct = new Map<string, string[]>();
  for (const e of entries) if (e.section) direct.set(e.section, [...(direct.get(e.section) ?? []), e.id]);
  const oldSub = (id: string): string[] => [...(direct.get(id) ?? []), ...old.filter((s) => String(s.parent) === id).flatMap((c) => oldSub(String(c.id)))];
  const oldSets = new Map(old.map((s) => [String(s.id), new Set(oldSub(String(s.id)))]));
  const ownIds = new Set(plan.state.sections.map((s) => String(s.id)));
  const pairs: Array<{ j: number; n: string; o: string }> = [];
  for (const n of plan.state.sections) {
    const ns = new Set(t.subtree(String(n.id)));
    for (const [oid, os] of oldSets) {
      if (!os.size) continue;
      if (oid !== String(n.id) && ownIds.has(oid)) continue; // a live section's id is never handed to another section
      let inter = 0;
      for (const e of ns) if (os.has(e)) inter++;
      const j = inter / (ns.size + os.size - inter);
      if (j >= rules.reuseJaccard) pairs.push({ j: String(n.id) === oid ? j + 10 : j, n: String(n.id), o: oid }); // a section that already has this id keeps it first
    }
  }
  pairs.sort((a, b) => b.j - a.j || (a.n < b.n ? -1 : 1) || (a.o < b.o ? -1 : 1));
  const usedN = new Set<string>(), usedO = new Set<string>(), map = new Map<string, string>();
  for (const p of pairs) {
    if (usedN.has(p.n) || usedO.has(p.o)) continue;
    usedN.add(p.n); usedO.add(p.o); map.set(p.n, p.o);
  }
  const R = (id: string) => map.get(id) ?? id;
  for (const s of plan.state.sections) {
    s.id = R(String(s.id)) as unknown as SectionId;
    if (s.parent) s.parent = R(String(s.parent)) as unknown as SectionId;
    s.childIds = s.childIds.map((c) => R(String(c)) as unknown as SectionId);
  }
  for (const [e, sec] of plan.state.assignment) plan.state.assignment.set(e, R(sec));
  plan.leftovers = new Map([...plan.leftovers].map(([k, v]) => [R(k), v]));
  plan.splitChildren = new Map([...plan.splitChildren].map(([k, v]) => [R(k), R(v)]));
  for (const r of plan.rejected) r.sectionId = R(r.sectionId);
  for (const j of plan.judged) j.id = R(j.id);
  plan.initialTitles = new Map([...plan.initialTitles].map(([k, v]) => [R(k), v]));
  plan.noSubject = new Set([...plan.noSubject].map(R));
  for (const m of [...plan.moves, ...plan.crossMoves]) { m.from = R(m.from); m.to = R(m.to); }
  for (const b of plan.blockedApprovals) b.from = R(b.from);
  for (const oid of map.values()) {
    const sec = plan.state.sections.find((s) => String(s.id) === oid)!;
    const o = old.find((x) => String(x.id) === oid)!;
    const ns = new Set(t.subtree(oid));
    const os = oldSets.get(oid)!;
    let inter = 0;
    for (const e of ns) if (os.has(e)) inter++;
    const jac = inter / (ns.size + os.size - inter);
    sec.created = o.created;
    sec.label = o.label;
    plan.reused.add(oid);
    if (jac >= rules.reuseKeepLabelJaccard && !(o.title.length > 60 || /[.!?]$/.test(o.title.trim()))) {
      // same section, same name
      sec.title = o.title; sec.summary = o.summary; sec.summaryHash = o.summaryHash;
      sec.memberCountAtLastLabel = o.memberCountAtLastLabel;
      sec.dirty = false;
      plan.labelKept.add(oid);
    } else {
      sec.dirty = true; // id kept, membership moved enough that the name is asked again
    }
  }
}

/** The parts of a RebuildPlan the labelling pass reads and writes (labelNewSections builds just these for a sweep split). */
export type LabelPlan = Pick<RebuildPlan, "domain" | "state" | "rejected" | "leftovers" | "splitChildren" | "unnamed" | "reused" | "noSubject" | "labelKept" | "initialTitles">;

export async function labelTree(
  plan: LabelPlan, t: Tree, byEntry: Map<string, RebuildEntry>, namer: Namer, rules: TreeRules,
  notify?: (m: string) => void,
): Promise<void> {
  const maxDepth = Math.max(0, ...plan.state.sections.map((s) => s.depth));
  const info = (e: string): SectionMember => ({ title: byEntry.get(e)!.title, summary: byEntry.get(e)!.summary });
  const sample = (sec: Section): SectionMember[] => {
    const id = String(sec.id);
    const own = t.direct(id);
    const kids = t.kids(id);
    if (!kids.length) return own.slice(0, 12).map(info);
    const out = own.slice(0, 3).map(info);
    const weights = kids.map((k) => Math.max(1, t.subtree(String(k.id)).length));
    const total = weights.reduce((a, b) => a + b, 0);
    kids.forEach((k, i) => {
      const quota = Math.max(1, Math.round((weights[i] / total) * 10));
      out.push(...t.subtree(String(k.id)).slice(0, quota).map(info));
    });
    return out;
  };

  async function labelGroup(sibs: Section[], parent: Section | null): Promise<void> {
    const done: string[] = [];
    const ask = async (sec: Section, forbidden?: string[]) => {
      const members = sample(sec);
      await new Promise<void>((r) => setImmediate(r));
      plan.noSubject.delete(String(sec.id));
      try {
        if (sec.depth > SECTION_TREE.llmNamingMaxDepth) throw new Error("auto");
        const r = await namer({ members, depth: sec.depth, maxDepth, domain: plan.domain, parentTitle: parent?.title, siblingSummaries: done.slice(), forbidden, fixedTitle: forbidden ? undefined : plan.initialTitles.get(String(sec.id)) });
        sec.title = r.title.trim() || fallbackTitle(members);
        if (!r.title.trim()) plan.noSubject.add(String(sec.id));
        sec.summary = r.summary;
      } catch (err) {
        sec.title = fallbackTitle(members);
        plan.noSubject.add(String(sec.id));
        if ((err as Error).message !== "auto") { plan.unnamed.push(String(sec.id)); notify?.(`label failed for ${sec.id}: ${(err as Error).message}`); }
      }
      sec.dirty = false;
      sec.memberCountAtLastLabel = sec.memberCount;
    };
    for (const sec of sibs) {
      if (!plan.labelKept.has(String(sec.id))) await ask(sec);
      done.push(sec.summary || sec.title);
    }
    // A split child whose label restates the parent is re-asked once with the parent's title forbidden;
    // if it still restates, only that child folds back. A split child the namer could not name (no subject) folds back too.
    // If fewer than three split children would remain, all of them fold.
    if (parent) {
      const splitKids = sibs.filter((s) => plan.splitChildren.get(String(s.id)) === String(parent.id));
      const bad: Section[] = [];
      const reasonOf = new Map<string, string>();
      for (const k of splitKids) {
        if (plan.noSubject.has(String(k.id))) {
          notify?.(`split child ${k.id} has no subject (the namer failed); folding it back`);
          bad.push(k); reasonOf.set(String(k.id), "child-has-no-subject");
          continue;
        }
        if (!restatesParent(k.title, parent.title, rules)) continue;
        notify?.(`label "${k.title}" restates parent "${parent.title}"; asking again`);
        const first = k.title;
        plan.labelKept.delete(String(k.id));
        await ask(k, [parent.title, first]);
        if (plan.noSubject.has(String(k.id))) {
          bad.push(k); reasonOf.set(String(k.id), "child-has-no-subject");
        } else if (restatesParent(k.title, parent.title, rules)) {
          notify?.(`split rejected for ${k.id}: "${k.title}" still restates "${parent.title}"`);
          bad.push(k);
        }
      }
      if (bad.length) {
        const fold = splitKids.length - bad.length >= SECTION_TREE.minCoherentGroups ? bad : splitKids;
        for (const k of fold) {
          const reason = reasonOf.get(String(k.id)) ?? (bad.includes(k) ? "child-label-restates-parent" : "too-few-children-left");
          foldBack(plan, t, parent, k);
          plan.rejected.push({
            sectionId: String(parent.id), n: t.subtree(String(parent.id)).length, reason,
            detail: { parent: parent.title, child: k.title } });
        }
        if (fold === splitKids) plan.leftovers.delete(String(parent.id));
        t.normalize();
        sibs = sibs.filter((s) => !fold.includes(s));
      }
    }
    for (const sec of sibs) {
      const kids = t.kids(String(sec.id));
      if (kids.length) await labelGroup(kids, sec);
    }
  }
  await labelGroup(t.st.sections.filter((s) => s.parent === null), null);
}

export function rootTitleId(plan: LabelPlan, id: string): string {
  let cur = plan.state.sections.find((s) => String(s.id) === id);
  for (let g = 0; cur && cur.parent && g < 64; g++) cur = plan.state.sections.find((s) => String(s.id) === String(cur!.parent));
  return cur ? String(cur.id) : id;
}

