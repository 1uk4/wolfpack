// split from reorg.ts: pure move, no logic change.
import { join } from "node:path";
import type { Section, SectionId } from "@wolfpack/kb-core/knowledge";
import { SECTION_TREE } from "@wolfpack/engine";
import { cosine, type EntryVector } from "../state/embed.js";
import type { ReorgResult } from "./reorg-types.js";
import { entriesPointingAt, writeEntrySection } from "./reorg-disk.js";

// ════════════════════════════════════════════════════════════════════════════
// Rebuild phases
// ════════════════════════════════════════════════════════════════════════════

/**
 * Collapse root pairs with centroid cosine > rootMergeSimilarity. The smaller
 * root becomes a child of the larger one, preserving its subtree. Catches
 * semantically overlapping roots (e.g. "Pi-Durable Infrastructure" and
 * "Pi Durable Integration") that both exceed minRootRatio independently.
 *
 * Shared by rebuild + incremental. Both paths should produce the same tree
 * invariants after their structural work — that's how we avoid ever needing
 * a rebuild to recover shape quality.
 */
export function mergeSimilarRoots(
  sections: Section[],
  allVectors: EntryVector[],
  domains: string[],
  result: ReorgResult,
  notify: ((m: string) => void) | undefined,
): Section[] {
  const stConfig = SECTION_TREE;

  // Count descendants (direct + all children's direct) once per section.
  function totalFor(sec: Section): number {
    let total = sec.memberCount;
    for (const c of sections.filter((s) => s.parent === sec.id)) total += totalFor(c);
    return total;
  }

  for (const domain of domains) {
    const domainEntries = allVectors.filter((v) => v.domain === domain).length;
    // Floor: don't collapse below the target root count. All wolfpack entries
    // are naturally similar; without a floor, every pair above threshold
    // chains into one mega-root.
    const targetRoots = Math.max(3, Math.round(Math.sqrt(domainEntries) * stConfig.rootCountFactor));

    let changed = true;
    while (changed) {
      changed = false;
      const roots = sections.filter((s) => s.domain === domain && s.parent === null);
      if (roots.length <= targetRoots) break;
      // Find the MOST similar pair across all pairs; merge only that one per
      // iteration so we don't chain-collapse through a weakly-similar bridge.
      let bestI = -1,
        bestJ = -1;
      let bestSim: number = stConfig.rootMergeSimilarity;
      for (let i = 0; i < roots.length; i++) {
        for (let j = i + 1; j < roots.length; j++) {
          const sim = cosine(roots[i].centroid, roots[j].centroid);
          if (sim > bestSim) {
            bestSim = sim;
            bestI = i;
            bestJ = j;
          }
        }
      }
      if (bestI < 0) break;
      const [larger, smaller] = totalFor(roots[bestI]) >= totalFor(roots[bestJ]) ? [roots[bestI], roots[bestJ]] : [roots[bestJ], roots[bestI]];
      notify?.(
        `  merge root: "${smaller.title || smaller.id}" (${totalFor(smaller)}) → "${larger.title || larger.id}" (${totalFor(larger)}) [cos=${bestSim.toFixed(2)}]`,
      );
      smaller.parent = larger.id;
      smaller.depth = larger.depth + 1;
      const bump = (parentId: SectionId, d: number): void => {
        for (const s of sections) {
          if (s.parent === parentId) {
            s.depth = d;
            bump(s.id, d + 1);
          }
        }
      };
      bump(smaller.id, smaller.depth + 1);
      if (!larger.childIds.includes(smaller.id)) larger.childIds.push(smaller.id);
      larger.dirty = true;
      result.merges++;
      changed = true;
    }
  }
  return sections;
}

/**
 * Collapse grouping wrappers whose entries are concentrated in a single
 * dominant child (>= dominantChildThreshold). The wrapper is removed and
 * all its children (dominant + minority) are promoted to the wrapper's
 * parent, becoming siblings there. Kills "wrapper named after its dominant
 * child" chains that add no navigational value.
 *
 * Shared by rebuild + incremental.
 */
export function promoteDominantChildren(
  sections: Section[],
  domains: string[],
  domainsRoot: string,
  result: ReorgResult,
  notify: ((m: string) => void) | undefined,
  dryRun?: boolean,
): Section[] {
  const stConfig = SECTION_TREE;

  function totalFor(sec: Section): number {
    let total = sec.memberCount;
    for (const c of sections.filter((s) => s.parent === sec.id)) total += totalFor(c);
    return total;
  }

  for (const domain of domains) {
    const eDir = join(domainsRoot, domain, "entries");
    let changed = true;
    while (changed) {
      changed = false;
      // Walk deepest-first so promotions cascade correctly up the tree.
      const wrappers = sections.filter((s) => s.domain === domain && s.memberCount === 0).sort((a, b) => b.depth - a.depth);
      for (const wrapper of wrappers) {
        const kids = sections.filter((s) => s.parent === wrapper.id);
        if (kids.length < 2) continue; // nothing to collapse
        const totals = kids.map((k) => ({ k, n: totalFor(k) }));
        const grand = totals.reduce((sum, t) => sum + t.n, 0);
        if (grand === 0) continue;
        const dominant = totals.find((t) => t.n / grand >= stConfig.dominantChildThreshold);
        if (!dominant) continue;

        notify?.(
          `  promote: wrapper "${wrapper.title || wrapper.id}" dominated by "${dominant.k.title || dominant.k.id}" (${dominant.n}/${grand}); promoting ${kids.length} children to parent`,
        );

        // Safety check: in-memory memberCount==0 may be stale after upstream
        // mutations. Before deleting the wrapper, scan disk for any entries
        // whose frontmatter still points at it and reassign them to the
        // dominant child so we never orphan an entry via wrapper deletion.
        const strays = entriesPointingAt(eDir, wrapper.id);
        if (strays.length > 0) {
          notify?.(`    reassigning ${strays.length} stray entries from "${wrapper.id}" → "${dominant.k.id}"`);
          for (const eid of strays) writeEntrySection(eDir, eid, dominant.k.id, dryRun);
          dominant.k.memberCount += strays.length;
          dominant.k.dirty = true;
        }

        // Reparent every child of the wrapper to the wrapper's parent.
        for (const kid of kids) {
          kid.parent = wrapper.parent;
          kid.depth = wrapper.depth; // depth of wrapper's parent + 1 == wrapper's depth
          // Fix all its descendants' depths.
          const bump = (parentId: SectionId, d: number): void => {
            for (const s of sections) {
              if (s.parent === parentId) {
                s.depth = d;
                bump(s.id, d + 1);
              }
            }
          };
          bump(kid.id, kid.depth + 1);
        }
        // Rewire parent's childIds.
        if (wrapper.parent) {
          const parent = sections.find((s) => s.id === wrapper.parent);
          if (parent) {
            parent.childIds = parent.childIds.filter((c) => c !== wrapper.id);
            for (const kid of kids) {
              if (!parent.childIds.includes(kid.id)) parent.childIds.push(kid.id);
            }
            parent.dirty = true;
          }
        }
        sections = sections.filter((s) => s.id !== wrapper.id);
        result.merges++;
        changed = true;
        break; // re-sort after each change
      }
    }
  }
  return sections;
}
