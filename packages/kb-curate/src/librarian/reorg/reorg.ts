/**
 * reorg — section maintenance: split overflows, merge underfull, crystallize unplaced.
 *
 * Extracted from cli.ts for reuse by the harness sweep worker.
 */
import { join } from "node:path";
import type { ReorgResult } from "./reorg-types.js";
export type { ReorgResult } from "./reorg-types.js";
import { parseFrontmatter } from "@wolfpack/engine";
import type { Engine } from "@wolfpack/engine";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import type { Section, SectionId } from "@wolfpack/kb-core/knowledge";
import { readSections, foldSections, readSectionIndex } from "@wolfpack/kb-store/store";
import { readLedger, appendLedger, foldRegistry } from "@wolfpack/kb-store/store";
import { renderDomainDigest, renderDomainIndex } from "../produce/domains.js";
import { hasDomainsDir, listDomainDirs, listEntryIdsIn, readEntryFileIn } from "@wolfpack/kb-store/store";
import { writeState } from "../state/curator-state.js";
import { shouldMerge, type EntryWithVector } from "../tree/hierarchy.js";
import { type SectionMember } from "../sweep/summarize.js";
import { splitAsParentChild, placeEntry, checkInvariants } from "../tree/section-tree.js";
import { SECTION_TREE } from "@wolfpack/engine";
import { createEmbedder, buildEntryVectors, type Embedder, type EntryVector } from "../state/embed.js";
import { computeCentroid } from "../tree/hierarchy.js";
import { ev, type KbEvent } from "@wolfpack/kb-store/shared";
import { withKbLock } from "@wolfpack/kb-store/store";
import {
  planRebuild,
  renderProposal,
  loadRebuildEntries,
  loadGrouped,
  listEntryIds,
  currentTreeStart,
  fillMissingCentroids,
  engineNamer,
  type RebuildPlan,
} from "../rebuild/rebuild.js";
import { commitRebuild } from "@wolfpack/kb-store/store";
import { recoverAndRender } from "../rebuild/rebuild-recover.js";
import { enginePartitioner, fileSplitCache, freshOrCached, readOnlyOverlay, type SplitCache } from "../tree/llm-split.js";

import {
  primeListed,
  resetRunState,
  secOf,
  mkSectionId,
  writeEntrySection,
  repinGroups,
  mkChildSection,
  rerenderRegistry,
  persistDomains,
} from "./reorg-disk.js";
export { writeEntrySection, repinGroups, readSectionCounts, persistDomains } from "./reorg-disk.js";
import { collapseSingleChildChains, llmLabelSection } from "./reorg-labels.js";

import { mergeSimilarRoots, promoteDominantChildren } from "./reorg-roots.js";

/** Shared state for a single incremental `reorgDomain` call. */
interface IncrementalCtx {
  opts: ReorgOptions;
  domainsRoot: string;
  allVectors: EntryVector[];
  result: ReorgResult;
  events: KbEvent[];
}

export interface ReorgOptions {
  engine: Engine;
  roots: KbRoots;
  /** Embedder to reuse (the sweep tick's); default: a new one. */
  embedder?: Embedder;
  /** Only reorg these domains (default: all) */
  domains?: string[];
  /** Only check these sections (for post-sweep targeted reorg) */
  touchedSections?: Set<string>;
  /** Rebuild the section tree: by default from the current tree, judging and splitting only oversized sections (k-means split proposals, LLM labels); `rebuildFrom: "scratch"` starts from one root. */
  rebuild?: boolean;
  /**
   * Incremental reorg: no disk writes, no ledger appends, no LLM labeling.
   * With `rebuild`: the full flow runs, labels included, so LLM calls ARE made
   * and the embedder may add vectors to its cache; no entry file, sections
   * snapshot or ledger line is written (the LLM split proposals are cached in the
   * den-local split-cache.json so that a later --yes reproduces the approved plan).
   */
  dryRun?: boolean;
  /** With rebuild: start from the current tree (default; only oversized sections are judged) or from one root. */
  rebuildFrom?: "current" | "scratch";
  /** With rebuild: also apply refinement moves into another top-level section (default: only listed for approval). */
  applyCrossMoves?: boolean;
  /** With rebuild: apply only these cross-section moves (entry ids); the rest stay listed as needing approval. */
  approvedCrossMoves?: string[];
  /** Test seam: where LLM split proposals are cached (default: split-cache.json in the den-local dir, shared by --dry-run and --yes). */
  splitCache?: SplitCache;
  /** With rebuild: ignore cached split proposals and ask the LLM again, overwriting the cache entries (for a dry run that wants new proposals). */
  freshSplit?: boolean;
  /** With rebuild: commit although some section's split was proposed afresh (a cache miss since the dry run) instead of by the proposal the owner reviewed. */
  allowUncachedSplit?: boolean;
  /** With rebuild: commit although some section's split was decided by the k-means fallback (the LLM call failed). */
  allowKmeansFallback?: boolean;
  /** With rebuild: commit even if the new tree has fewer than half the current sections. */
  allowCollapse?: boolean;
  /** With rebuild + dryRun: where to write the proposal markdown (the only file a dry-run rebuild writes). */
  proposalPath?: string;
  /** Treat every section as dirty (re-label all, not just changed ones). */
  resummarizeAll?: boolean;
  notify?: (msg: string) => void;
}

/**
 * Reorganize (or rebuild) the section tree. Holds the KB write lock for the
 * whole run, waiting up to 15 min for another sweep/reorg/rebuild to finish:
 * two writers at once overwrite each other's section trees.
 */
export async function reorg(opts: ReorgOptions): Promise<ReorgResult> {
  if (opts.dryRun) return reorgUnlocked(opts);
  const lockOpts = { waitMs: 15 * 60_000 };
  if (opts.rebuild) {
    // A rebuild PLANS outside the lock (minutes of LLM calls must not stall the sweep) and takes it only to
    // commit, where the entry set is re-checked. A half-applied earlier commit is finished first.
    await withKbLock(
      opts.roots,
      async () => {
        recoverAndRender(opts.roots, opts.notify);
      },
      lockOpts,
    );
    return reorgUnlocked(opts);
  }
  return withKbLock(
    opts.roots,
    async () => {
      recoverAndRender(opts.roots, opts.notify);
      return reorgUnlocked(opts);
    },
    lockOpts,
  );
}

/**
 * The split cache for a rebuild. A dry run reads and WRITES split-cache.json (it is how proposals get reviewed and cached);
 * --fresh-split makes its reads miss while still writing. A real run (--yes) only READS it: its writes go to an in-memory
 * overlay (--fresh-split there = reads miss, nothing reaches the file).
 */
function splitCacheFor(opts: ReorgOptions, roots: KbRoots): SplitCache {
  const base = opts.splitCache ?? fileSplitCache(join(roots.denLocal, "split-cache.json"));
  if (opts.dryRun) return freshOrCached(base, !!opts.freshSplit);
  const overlay = readOnlyOverlay(base);
  return opts.freshSplit ? { get: () => undefined, set: overlay.set } : overlay;
}

async function reorgUnlocked(opts: ReorgOptions): Promise<ReorgResult> {
  try {
    return await reorgRun(opts);
  } finally {
    resetRunState();
  } // a run that throws leaves no moves behind for the next caller
}

async function reorgRun(opts: ReorgOptions): Promise<ReorgResult> {
  const { engine, roots, notify } = opts;
  const domainsRoot = join(roots.kbBase, "domains");
  if (!hasDomainsDir(roots)) {
    return { splits: 0, merges: 0, crystallized: 0, placements: 0, labelsUpdated: 0, domains: [] };
  }

  const allDomains = listDomainDirs(roots);
  const domains = opts.domains ? allDomains.filter((d) => opts.domains!.includes(d)) : allDomains;

  if (domains.length === 0) return { splits: 0, merges: 0, crystallized: 0, placements: 0, labelsUpdated: 0, domains: [] };

  primeListed(roots);
  const log = readLedger(roots);
  const reg = foldRegistry(log);
  const embedder = opts.embedder ?? createEmbedder(roots);
  const allVectors = await buildEntryVectors(roots, reg, embedder);
  // Read sections from file, or fold from ledger, or bootstrap from entry frontmatter
  let sections = readSections(roots);
  if (sections.length === 0 && log.length > 0) {
    sections = foldSections(log);
    if (sections.length > 0) {
      fillMissingCentroids(sections, join(roots.kbBase, "domains"), allVectors);
      notify?.(`Bootstrapped ${sections.length} sections from ledger`);
    }
  }
  // Last resort: bootstrap from entry frontmatter + vectors
  if (sections.length === 0 && allVectors.length > 0) {
    const secMembers = new Map<string, typeof allVectors>();
    for (const v of allVectors) {
      const eDir = join(domainsRoot, v.domain, "entries");
      const raw = readEntryFileIn(eDir, v.entryId);
      if (raw === null) continue;
      const { fields } = parseFrontmatter(raw);
      const sec = secOf(v.entryId, fields);
      if (!sec) continue;
      if (!secMembers.has(sec)) secMembers.set(sec, []);
      secMembers.get(sec)!.push(v);
    }
    if (secMembers.size > 0) {
      const today = new Date().toISOString().split("T")[0];
      for (const [secId, members] of secMembers) {
        const domain = secId.replace(/^sec-/, "").replace(/-[^-]+$/, "");
        // Compute centroid from member vectors
        const dim = members[0]?.vector?.length ?? 768;
        const centroid = new Array(dim).fill(0);
        for (const m of members) {
          for (let i = 0; i < dim; i++) centroid[i] += m.vector[i] ?? 0;
        }
        for (let i = 0; i < dim; i++) centroid[i] /= members.length;
        // Generate label from section ID
        const label = secId.replace(/^sec-[^-]+-/, "").toLowerCase();
        sections.push({
          id: secId,
          domain,
          parent: null,
          depth: 0,
          label,
          title: `Section ${label}`,
          centroid,
          memberCount: members.length,
          childIds: [],
          summary: `${members.length} entries`,
          summaryHash: "",
          dirty: true,
          memberCountAtLastLabel: 0,
          created: today,
          updated: today,
        } as unknown as Section);
      }
      notify?.(`Bootstrapped ${sections.length} sections from entry frontmatter`);
    }
  }
  const events: KbEvent[] = [];
  const result: ReorgResult = { splits: 0, merges: 0, crystallized: 0, placements: 0, labelsUpdated: 0, domains: [] };

  // Full rebuild: planned entirely in memory per domain (outside the KB lock), then ONE locked commit per domain.
  if (opts.rebuild) {
    const vectorById = new Map(allVectors.map((v) => [v.entryId, v.vector]));
    try {
      for (const domain of domains) {
        const fileIds = listEntryIds(domainsRoot, domain);
        const entries = loadRebuildEntries(domainsRoot, domain, allVectors, readSectionIndex(roots));
        if (entries.length === 0) {
          notify?.(`rebuild: ${domain} — no entries, skipping`);
          continue;
        }
        const oldSections = sections.filter((s) => String(s.domain) === domain);
        const from = opts.rebuildFrom ?? "current";
        const start = from === "current" ? currentTreeStart(oldSections, entries, domain) : undefined;
        notify?.(`rebuild: ${domain} (${entries.length} entries, from ${start ? "the current tree" : "scratch"})`);
        const plan = await planRebuild({
          domain,
          entries,
          namer: engineNamer(engine),
          notify,
          start,
          applyCrossMoves: opts.applyCrossMoves,
          approvedCrossMoves: opts.approvedCrossMoves,
          partitioner: enginePartitioner(engine),
          splitCache: splitCacheFor(opts, roots),
          diagnostics: opts.dryRun,
          grouped: loadGrouped(domainsRoot, domain),
          oldSections,
        });
        plan.fileIds = fileIds;
        result.splits += plan.splitChildren.size;
        result.placements += plan.state.assignment.size;
        result.labelsUpdated += plan.state.sections.length - plan.labelKept.size;
        result.rebuilt = true;
        result.plans = [...(result.plans ?? []), plan];
        result.proposal = (result.proposal ?? "") + renderProposal(plan);
        // Recorded before the commit so the re-render below also covers a commit that fails midway.
        result.domains.push(domain);
        if (opts.dryRun) continue;
        // Only a dry run writes the cache: the proposals the owner approved were cached by it (den-local split-cache.json, keyed by member set), so this
        // commit reproduces them. A miss means the member set changed since (or no dry run was done): say so.
        const asked = plan.judged.filter((j) => j.source === "llm" && j.cached === false);
        if (asked.length) {
          const list = asked.map((j) => j.id).join(", ");
          if (!opts.allowUncachedSplit) {
            throw new Error(
              `rebuild: ${asked.length} section(s) were not in the dry-run cache, so the LLM was asked again and the tree may differ from the proposal you reviewed (${list}); aborting before any write (a real run never saves proposals). Re-run \`rebuild ${domain} --dry-run\` to see AND cache the new proposals, review them, then \`--yes\`; or pass --allow-uncached-split to commit this plan as it is`,
            );
          }
          notify?.(
            `  ${asked.length} section(s) were not in the dry-run cache, so the LLM was asked again; the tree may differ from the approved proposal (--allow-uncached-split): ${list}`,
          );
        }
        const fell = plan.judged.filter((j) => j.fallbackReason);
        if (fell.length && !opts.allowKmeansFallback) {
          throw new Error(
            `rebuild: ${fell.length} section(s) fell back to k-means because the LLM split proposal failed (${fell.map((j) => `${j.id}: ${j.fallbackReason}`).join("; ")}); aborting before any write. Re-run, or pass --allow-kmeans-fallback to accept the k-means grouping`,
          );
        }
        const { entriesWritten, orphansPlaced } = await withKbLock(
          roots,
          async () => commitRebuild(roots, plan, { vectorOf: (id) => vectorById.get(id), allowCollapse: opts.allowCollapse, notify }),
          { waitMs: 15 * 60_000 },
        );
        notify?.(
          `  committed: ${entriesWritten} entry file(s) rewritten, ${plan.state.sections.length} sections` +
            (orphansPlaced.length ? `, ${orphansPlaced.length} orphan(s) placed by similarity` : ""),
        );
      }
    } finally {
      // Domains already committed (or being committed) must get a consistent registry/digest/index even if a later one failed.
      if (!opts.dryRun && result.domains.length > 0) {
        await withKbLock(
          roots,
          async () => {
            recoverAndRender(roots, notify);
            rerenderRegistry(roots, false);
            repinGroups(roots, result.domains, false);
            for (const domain of result.domains) {
              renderDomainDigest(roots, domain);
              renderDomainIndex(roots, domain);
            }
          },
          { waitMs: 15 * 60_000 },
        );
      }
    }
    if (opts.dryRun) {
      if (opts.proposalPath && result.proposal) writeState(opts.proposalPath, result.proposal);
      notify?.(
        `rebuild dry-run: ${result.placements} entries planned; no entry, sections or ledger file was written (LLM label calls were made and the vector cache may have been warmed)`,
      );
      return result;
    }
    notify?.(`rebuild done: ${result.placements} entries placed, ${result.labelsUpdated} sections newly labeled`);
    return result;
  }

  const ictx: IncrementalCtx = { opts, domainsRoot, allVectors, result, events };
  for (const domain of domains) {
    sections = await reorgDomain(domain, sections, ictx);
  }

  // Persist ledger first so the re-rendered registry sees the new events.
  if (!opts.dryRun && events.length > 0) appendLedger(roots, events);
  rerenderRegistry(roots, opts.dryRun);

  // Shared tail: run the same structural quality passes as rebuild so the
  // incremental path maintains the same tree invariants and we never need
  // to "rebuild to recover shape".
  sections = mergeSimilarRoots(sections, allVectors, result.domains, result, notify);
  sections = promoteDominantChildren(sections, result.domains, domainsRoot, result, notify, opts.dryRun);
  for (const domain of result.domains) {
    const eDir = join(domainsRoot, domain, "entries");
    sections = collapseSingleChildChains(sections, domain, eDir, notify, opts.dryRun);
  }

  repinGroups(roots, domains, opts.dryRun);
  persistDomains(roots, sections, result.domains, opts.dryRun);

  notify?.(
    opts.dryRun
      ? `reorg dry-run: ${result.splits} splits, ${result.merges} merges, ${result.crystallized} crystallized, ${result.labelsUpdated} labeled (no writes)`
      : `reorg done: ${result.splits} splits, ${result.merges} merges, ${result.crystallized} crystallized, ${result.labelsUpdated} labeled`,
  );
  return result;
}

// ════════════════════════════════════════════════════════════════════════════
// Incremental per-domain
// ════════════════════════════════════════════════════════════════════════════

/**
 * Run the full incremental pipeline for one domain: split overflow, merge
 * underfull, place unplaced, prune empty, fix invariants, enforce branching
 * factor, detect drift, label dirty sections (with bubble-up).
 */
async function reorgDomain(domain: string, sections: Section[], ctx: IncrementalCtx): Promise<Section[]> {
  const { opts, domainsRoot, allVectors, result, events } = ctx;
  const { engine, notify } = opts;
  notify?.(`reorg: ${domain}`);
  const domainVectors = allVectors.filter((v) => v.domain === domain);
  notify?.(`  ${domainVectors.length} entries with vectors`);
  const eDir = join(domainsRoot, domain, "entries");

  const entrySectionMap = new Map<string, string>();
  {
    for (const id of listEntryIdsIn(eDir)) {
      const raw = readEntryFileIn(eDir, id);
      if (raw === null) continue;
      const { fields } = parseFrontmatter(raw);
      const eid = String(fields.id ?? id);
      const sec = secOf(eid, fields);
      if (sec) entrySectionMap.set(eid, sec);
    }
  }

  // Build section→members map. An entry whose section isn't in this domain's
  // tree (another domain's section, or a deleted one) counts as unplaced, so the
  // placement pass below re-homes it.
  const domainSectionIds = new Set(sections.filter((s) => s.domain === domain).map((s) => s.id as string));
  const sectionMembers = new Map<string, EntryWithVector[]>();
  const unplaced: EntryWithVector[] = [];
  for (const v of domainVectors) {
    const sec = entrySectionMap.get(v.entryId);
    if (sec && domainSectionIds.has(sec)) {
      if (!sectionMembers.has(sec)) sectionMembers.set(sec, []);
      sectionMembers.get(sec)!.push({
        entryId: v.entryId,
        sectionId: sec as SectionId,
        vector: v.vector,
      });
    } else {
      unplaced.push({ entryId: v.entryId, sectionId: "" as SectionId, vector: v.vector });
    }
  }

  // If targeted, only check touched sections
  const domainSections = sections.filter((s) => s.domain === domain);
  const sectionsToCheck = opts.touchedSections ? domainSections.filter((s) => opts.touchedSections!.has(s.id)) : domainSections;

  // 1. Split overflow sections (parent+child, not siblings)

  const domainCentroid = domainVectors.length > 0 ? computeCentroid(domainVectors.map((v) => v.vector)) : [];
  const stCfg = SECTION_TREE;
  const toSplit = sectionsToCheck.filter((s) => (sectionMembers.get(s.id)?.length ?? 0) > stCfg.splitThreshold);
  for (const sec of toSplit) {
    const members = sectionMembers.get(sec.id) ?? [];
    const splitResult = splitAsParentChild(sec, members, domainCentroid, sections);
    if (!splitResult) {
      notify?.(`  skip split: ${sec.id} (no clean cut)`);
      continue;
    }
    // Same min-balance guard as the rebuild post-split: skip lopsided cuts
    // (e.g. 9+1) that just orphan a semantic outlier under a fresh wrapper.
    const minSide = Math.min(splitResult.parentMembers.length, splitResult.childMembers.length);
    if (minSide < stCfg.splitMinBalance) {
      notify?.(
        `  skip split: ${sec.id} (${members.length}) — imbalanced ${splitResult.parentMembers.length}+${splitResult.childMembers.length} < min ${stCfg.splitMinBalance}`,
      );
      continue;
    }
    notify?.(`  split: ${sec.id} (${members.length} entries) → parent(${splitResult.parentMembers.length}) + child(${splitResult.childMembers.length})`);

    // Parent keeps its ID, child is new
    sec.childIds.push(splitResult.childSection.id);
    sec.memberCount = splitResult.parentMembers.length;
    sec.dirty = true;
    sections = [...sections, splitResult.childSection];
    result.splits++;

    events.push(
      ev.sectionCreated({
        sectionId: splitResult.childSection.id,
        domain,
        parent: sec.id,
        label: String(splitResult.childSection.label),
      }),
    );

    // Update entry frontmatter for reassigned entries
    for (const [entryId, newSecId] of splitResult.reassignment) {
      writeEntrySection(eDir, entryId, newSecId, opts.dryRun);
      events.push(ev.entryPlaced({ entryId, sectionId: newSecId, basis: "routed", fit: 1 }));
      result.placements++;
    }

    // Update sectionMembers map
    sectionMembers.set(
      sec.id,
      splitResult.parentMembers.map((m) => ({ ...m, sectionId: sec.id })),
    );
    sectionMembers.set(
      splitResult.childSection.id,
      splitResult.childMembers.map((m) => ({ ...m, sectionId: splitResult.childSection.id })),
    );
  }

  // 2. Merge underfull sections
  for (const sec of [...sections].filter((s) => s.domain === domain)) {
    const parentId = shouldMerge(sec);
    if (!parentId) continue;
    const parent = sections.find((s) => s.id === parentId);
    if (!parent) continue;
    const members = sectionMembers.get(sec.id) ?? [];
    notify?.(`  merge: ${sec.id} (${members.length} entries) → ${parentId}`);

    for (const m of members) {
      writeEntrySection(eDir, m.entryId, parentId, opts.dryRun);
      events.push(ev.entryPlaced({ entryId: m.entryId, sectionId: parentId, basis: "routed", fit: 1 }));
      result.placements++;
    }

    const parentMembers = sectionMembers.get(parentId) ?? [];
    sectionMembers.set(parentId, [...parentMembers, ...members.map((m) => ({ ...m, sectionId: parentId as SectionId }))]);
    sectionMembers.delete(sec.id);
    parent.memberCount += members.length;
    parent.childIds = parent.childIds.filter((c) => c !== sec.id);
    parent.dirty = true;
    sections = sections.filter((s) => s.id !== sec.id);
    result.merges++;
  }

  // 3. Place unplaced entries via placeEntry (replaces old crystallize)
  if (!opts.touchedSections && unplaced.length > 0) {
    const placeEntryFn = placeEntry;
    notify?.(`  placing ${unplaced.length} unplaced entries`);
    for (const entry of unplaced) {
      // Read entry metadata for abstraction scoring
      const entryRaw = readEntryFileIn(eDir, entry.entryId);
      let meta: { kind?: string; maturity?: string } = {};
      if (entryRaw !== null) {
        const { fields } = parseFrontmatter(entryRaw);
        meta = { kind: fields.kind ? String(fields.kind) : undefined, maturity: fields.maturity ? String(fields.maturity) : undefined };
      }
      // Live filter: splits above may have added sections to this domain's tree.
      const decision = placeEntryFn(
        entry.vector,
        meta,
        sections.filter((s) => s.domain === domain),
        domainCentroid,
        sectionMembers,
        undefined,
        { legacyStops: true },
      );
      if (decision.sectionId !== "_unplaced") {
        const targetSec = sections.find((s) => s.id === decision.sectionId);
        if (targetSec) {
          writeEntrySection(eDir, entry.entryId, decision.sectionId, opts.dryRun);
          targetSec.memberCount++;
          const members = sectionMembers.get(decision.sectionId as string) ?? [];
          members.push(entry);
          sectionMembers.set(decision.sectionId as string, members);
          events.push(ev.entryPlaced({ entryId: entry.entryId, sectionId: decision.sectionId as SectionId, basis: "routed", fit: 1 }));
          result.placements++;
          notify?.(`  placed: ${entry.entryId} → ${decision.sectionId}`);
        }
      } else {
        // Nothing in this domain is close enough: give it its own root section
        // (as the sweep does for a NEW pick), named by the labeler and absorbed
        // or merged by the tree passes below. Never leave it outside the tree.
        const newId = mkSectionId(domain);
        sections.push(mkChildSection({ id: newId, domain, parent: null, depth: 0, centroid: entry.vector, memberCount: 1 }));
        writeEntrySection(eDir, entry.entryId, newId, opts.dryRun);
        sectionMembers.set(newId as string, [entry]);
        events.push(ev.sectionCreated({ sectionId: newId, domain, parent: null, label: String(newId).slice(-7) }));
        events.push(ev.entryPlaced({ entryId: entry.entryId, sectionId: newId, basis: "crystallized", fit: Math.max(0, Math.min(1, decision.fit || 0)) }));
        result.placements++;
        notify?.(`  placed: ${entry.entryId} → ${newId} (new section)`);
      }
    }
  }

  // 4. Prune empty sections (0 entries, 0 children)
  const beforePrune = sections.length;
  sections = sections.filter((s) => {
    if (s.domain !== domain) return true;
    const members = sectionMembers.get(s.id) ?? [];
    const hasChildren = sections.some((c) => c.parent === s.id);
    if (members.length === 0 && !hasChildren) {
      notify?.(`  prune: ${s.id} "${s.title}" (empty)`);
      // Remove from parent's childIds
      if (s.parent) {
        const parent = sections.find((p) => p.id === s.parent);
        if (parent) parent.childIds = parent.childIds.filter((c) => c !== s.id);
      }
      result.merges++;
      return false;
    }
    return true;
  });
  if (beforePrune > sections.length) {
    notify?.(`  pruned ${beforePrune - sections.length} empty section(s)`);
  }

  // 5. Invariant checks

  const totalDomainEntries = domainVectors.length;
  const violations = checkInvariants(sections, domain, sectionMembers, totalDomainEntries);
  for (const v of violations) {
    if (v.type === "weight_inversion") {
      // Swap parent and child
      const parent = sections.find((s) => s.id === v.section);
      const child = sections.find((s) => s.id === v.child);
      if (parent && child) {
        notify?.(`  fix inversion: ${parent.id} (${parent.memberCount}) <-> ${child.id} (${child.memberCount})`);
        // Swap parent relationship
        child.parent = parent.parent;
        child.depth = parent.depth;
        parent.parent = child.id;
        parent.depth = child.depth + 1;
        child.childIds = child.childIds.filter((c) => c !== parent.id);
        child.childIds.push(...parent.childIds.filter((c) => c !== child.id));
        parent.childIds = [child.id];
        // Actually this is complex — just mark dirty for now
        parent.dirty = true;
        child.dirty = true;
        result.merges++;
      }
    } else if (v.type === "singleton_root" && v.nearestNeighbor) {
      const sec = sections.find((s) => s.id === v.section);
      const neighbor = sections.find((s) => s.id === v.nearestNeighbor);
      if (sec && neighbor) {
        notify?.(`  absorb singleton: ${sec.id} "${sec.title}" → ${neighbor.id}`);
        // Move entries to neighbor
        const members = sectionMembers.get(sec.id as string) ?? [];
        for (const m of members) {
          writeEntrySection(eDir, m.entryId, neighbor.id, opts.dryRun);
          result.placements++;
        }
        // Transfer members
        const nMembers = sectionMembers.get(neighbor.id as string) ?? [];
        sectionMembers.set(neighbor.id as string, [...nMembers, ...members]);
        sectionMembers.delete(sec.id as string);
        neighbor.memberCount += members.length;
        neighbor.dirty = true;
        // Remove singleton
        sections = sections.filter((s) => s.id !== sec.id);
        result.merges++;
      }
    }
  }

  // 6. Branching factor: report only. Wrapper sections (0 direct entries, LLM-invented names) are never created;
  //    a wide parent is allowed up to hardMaxChildren, and past that a rebuild (which undoes the smallest split) is due.
  const ST = SECTION_TREE;
  for (const sec of sections.filter((s) => s.domain === domain)) {
    if (sec.childIds.length > ST.hardMaxChildren) {
      notify?.(`  width: ${sec.id} has ${sec.childIds.length} children (hard max ${ST.hardMaxChildren}); a rebuild is due`);
    } else if (sec.childIds.length > ST.maxChildrenPerSection) {
      notify?.(`  width: ${sec.id} has ${sec.childIds.length} children (soft limit ${ST.maxChildrenPerSection})`);
    }
  }

  // 7. Drift-based rename detection
  const driftCfg = SECTION_TREE;
  for (const sec of sections.filter((s) => s.domain === domain && !s.dirty)) {
    const lastCount = (sec as any).memberCountAtLastLabel ?? 0;
    const currentCount = sec.memberCount;
    if (lastCount > 0 && currentCount > 0) {
      const drift = Math.abs(currentCount - lastCount) / lastCount;
      if (drift >= driftCfg.driftRecalcThreshold) {
        notify?.(`  drift: ${sec.id} "${sec.title?.slice(0, 30)}" changed ${lastCount}→${currentCount} (${Math.round(drift * 100)}%)`);
        sec.dirty = true;
      }
    }
  }

  // 8. Label dirty sections (bottom-up, bubble to parents)
  // If --resummarize-all, mark every section dirty first (used after a prompt
  // or template change where every title/summary should be regenerated).
  if (opts.resummarizeAll) {
    for (const sec of sections.filter((s) => s.domain === domain)) sec.dirty = true;
  }
  // Re-collect dirty each iteration since bubble-up marks new sections
  let labelPass = 0;
  while (true) {
    const dirty = sections.filter((s) => s.domain === domain && s.dirty).sort((a, b) => b.depth - a.depth);
    if (dirty.length === 0 || labelPass > 5) break;
    labelPass++;
    for (const sec of dirty) {
      const members = sectionMembers.get(sec.id) ?? [];
      const memberInfo: SectionMember[] = [];
      for (const m of members) {
        const raw = readEntryFileIn(eDir, m.entryId);
        if (raw !== null) {
          const { fields } = parseFrontmatter(raw);
          memberInfo.push({
            title: String(fields.title ?? m.entryId),
            summary: fields.summary ? String(fields.summary) : undefined,
          });
        }
      }
      // For parent sections with no direct members, collect descendant entry titles
      if (memberInfo.length === 0 && sec.childIds.length > 0) {
        function collectFromChildren(parentId: SectionId, max: number): SectionMember[] {
          const result: SectionMember[] = [];
          const childMembers = sectionMembers.get(parentId as string) ?? [];
          for (const m of childMembers) {
            if (result.length >= max) break;
            const raw = readEntryFileIn(eDir, m.entryId);
            if (raw !== null) {
              const { fields } = parseFrontmatter(raw);
              result.push({ title: String(fields.title ?? m.entryId), summary: fields.summary ? String(fields.summary) : undefined });
            }
          }
          for (const cid of sections.filter((s) => s.parent === parentId).map((s) => s.id)) {
            if (result.length >= max) break;
            result.push(...collectFromChildren(cid, max - result.length));
          }
          return result;
        }
        memberInfo.push(...collectFromChildren(sec.id, 8));
      }
      if (opts.dryRun && memberInfo.length > 0) {
        notify?.(`  would label: ${sec.id} (${memberInfo.length} members)`);
      } else if (memberInfo.length > 0) {
        const ok = await llmLabelSection({
          engine,
          sec,
          memberInfo,
          sections,
          domain,
          withContext: true,
          touchUpdated: true,
          bubbleUp: true,
          notify,
        });
        if (ok) result.labelsUpdated++;
      }
    } // end while (label passes)

    result.domains.push(domain);
  }

  return sections;
}
