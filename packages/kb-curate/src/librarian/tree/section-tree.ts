/**
 * section-tree.ts — New section tree algorithm for KB v2.
 *
 * Implements k-means splitting of oversized sections for rebuilds and
 * recursive descent placement for incremental updates. The tree serves as
 * a navigable taxonomy: entries are leaves, sections are internal nodes.
 */
import { SECTION_TREE } from "@wolfpack/engine";
import { cosine, type Vector } from "../state/embed.js";
import { computeCentroid, type EntryWithVector } from "./hierarchy.js";
import type { Section, SectionId, DomainId } from "@wolfpack/kb-core/knowledge";
import { hashSectionId, hashSeed, rng, unit as unitVec, meanVec, cosine as trueCosine, DEFAULT_RULES } from "./tree-rules.js";

// ════════════════════════════════════════════════════════════════════════════
// Types
// ════════════════════════════════════════════════════════════════════════════

interface Violation {
  type: string;
  section: SectionId;
  [key: string]: unknown;
}

interface PlacementResult {
  sectionId: SectionId | "_unplaced";
  fit: number;
  depth: number;
}

interface SplitResult {
  parentMembers: EntryWithVector[];
  childSection: Section;
  childMembers: EntryWithVector[];
  reassignment: Map<string, SectionId>;
}

// ════════════════════════════════════════════════════════════════════════════
// 2. Place Entry (Recursive Descent)
// ════════════════════════════════════════════════════════════════════════════

/**
 * Recursive descent placement for a single new entry.
 *
 * Algorithm:
 * 1. Compute abstraction score from entry metadata
 * 2. Find root sections for the domain
 * 3. Recursive descent:
 *    - Compute cosine similarity to each child section's centroid
 *    - Best match = highest similarity
 *    - If best similarity < isolationThreshold → unplaced
 *    - Descent stops only at a leaf, when the parent keeps the entry (chooseChild margin rule), or at the
 *      safety-net config.maxDepth. There is no abstraction-based stop: the sweep has no real per-entry score.
 *    - With opts.legacyStops (rebuild and reorg only) the old rules apply instead: stop by abstraction score, no child margin.
 *    - If best child has children, continue descending
 *    - Otherwise place here
 */
export function placeEntry(
  entryVector: Vector,
  entryMeta: { kind?: string; maturity?: string },
  sections: Section[],
  domainCentroid: Vector,
  sectionMembers: Map<string, EntryWithVector[]>,
  config = SECTION_TREE,
  /** legacyStops: the pre-sweep rules (abstraction-score stop, no child margin, no maxDepth stop) kept for rebuild and reorg; the sweep omits it. */
  opts: { legacyStops?: boolean } = {},
): PlacementResult {
  const legacy = opts.legacyStops === true;
  const maxTreeDepth = Math.max(...sections.map((s) => s.depth), 1);
  const abstractionScore = Math.max(
    0,
    Math.min(1, (config.abstractionByKind[entryMeta.kind ?? ""] ?? config.defaultAbstraction) * (config.maturityMultiplier[entryMeta.maturity ?? ""] ?? 1.0)),
  );
  // Callers pass ONE domain's sections; the domain is read from the first.
  if (sections.length === 0) {
    return { sectionId: "_unplaced", fit: 0, depth: 0 };
  }

  const domain = sections[0].domain;
  const roots = sections.filter((s) => s.parent === null && s.domain === domain);

  if (roots.length === 0) {
    return { sectionId: "_unplaced", fit: 0, depth: 0 };
  }

  // Recursive descent helper
  function descend(candidates: Section[], currentDepth: number): PlacementResult {
    // Find best matching candidate
    let bestSection: Section | null = null;
    let bestSim = -1;

    for (const section of candidates) {
      const sim = cosine(entryVector, section.centroid);
      if (sim > bestSim) {
        bestSim = sim;
        bestSection = section;
      }
    }

    if (!bestSection || bestSim < config.isolationThreshold) {
      return { sectionId: "_unplaced", fit: bestSim, depth: currentDepth };
    }

    if (legacy ? abstractionScore <= currentDepth / maxTreeDepth : currentDepth + 1 >= config.maxDepth) {
      // sweep: safety net only (roots are depth 0, no section at depth >= maxDepth); legacy: too general to go deeper
      return { sectionId: bestSection.id, fit: bestSim, depth: currentDepth };
    }

    // Get children of best section
    const children = sections.filter((s) => s.parent === bestSection!.id);

    if (children.length === 0) {
      // Leaf section - place here
      return { sectionId: bestSection.id, fit: bestSim, depth: currentDepth };
    }

    // Stay-in-parent rule: with direct entries of its own (the "leftover group"), the parent keeps the entry unless it
    // is coherent with one child (see chooseChild).
    const pick = chooseChild(entryVector, bestSection, children, sections, sectionMembers, legacy ? 0 : CHILD_MARGIN);
    if (pick === "parent") return { sectionId: bestSection.id, fit: bestSim, depth: currentDepth };

    // Continue descending. A child chosen by the coherence rule that the next level then rejects as _unplaced (below the
    // isolation threshold) must not send the entry to the classify fallback / a NEW root: it already fits this parent.
    // The same holds when the rule did not apply (pick === null: few or no direct entries) and every child is below the threshold.
    const below = descend(pick ? [pick] : children, currentDepth + 1);
    return below.sectionId === "_unplaced" ? { sectionId: bestSection.id, fit: bestSim, depth: currentDepth } : below;
  }

  return descend(roots, 0);
}

/**
 * An entry leaves a parent's direct entries for a child only when the child's centred cosine beats the leftover group's
 * by more than this. Centred cosines sit in [-1, 1] and real child/leftover gaps are ~0.1-0.5 (validatePartition's
 * coherence gaps are the same scale), so 0.05 ignores near-ties without blocking clear fits. The parent's direct-entry
 * count no longer matters beyond minGroup: a crowded parent keeps an entry only when no child clearly fits better.
 */
const CHILD_MARGIN = 0.05;

/**
 * The stay-in-parent rule, the same coherence test tree-rules.validatePartition applies to a proposed split:
 * the parent's subtree vectors are centred, each child's subtree is a group, and the parent's DIRECT entries are
 * the leftover group. The entry (centred the same way) goes into a child only if that child's centroid is the
 * closest of the children AND closer than the leftover group's by more than CHILD_MARGIN; otherwise it stays a direct entry of the parent.
 *
 * Returns the child to descend into, "parent" to stay, or null when the rule cannot be applied (the parent has no
 * direct entries to be the leftover group, or no member vectors are known): the caller then descends by centroid.
 */
export function chooseChild(
  entryVector: Vector,
  parent: Section,
  children: Section[],
  sections: Section[],
  sectionMembers: Map<string, EntryWithVector[]>,
  margin = CHILD_MARGIN,
): Section | "parent" | null {
  const direct = (sectionMembers.get(String(parent.id)) ?? []).map((m) => m.vector);
  // The direct entries are a competing group only when there are enough of them to have a meaningful centroid (minGroup,
  // as in validatePartition); with fewer, the old rule (descend by centroid) applies.
  if (direct.length < DEFAULT_RULES.minGroup) return null;
  const subtree = (id: string): Vector[] => [
    ...(sectionMembers.get(id) ?? []).map((m) => m.vector),
    ...sections.filter((s) => String(s.parent) === id).flatMap((c) => subtree(String(c.id))),
  ];
  const groups = children.map((c) => ({ child: c, vecs: subtree(String(c.id)) })).filter((g) => g.vecs.length > 0);
  if (groups.length === 0) return null;
  const all = [...direct, ...groups.flatMap((g) => g.vecs)];
  const mean = meanVec(all);
  const centred = (v: Vector) => unitVec(v.map((x, i) => x - mean[i]));
  const centroidOf = (vs: Vector[]) => unitVec(meanVec(vs.map(centred)));
  const x = centred(entryVector);
  const leftSim = trueCosine(centroidOf(direct), x);
  let best: Section | null = null,
    bestSim = -Infinity;
  for (const g of groups) {
    const s = trueCosine(centroidOf(g.vecs), x);
    if (s > bestSim) {
      bestSim = s;
      best = g.child;
    }
  }
  // NaN case: a zero vector (entry equal to the section mean after centring) gives cosine 0, never NaN (tree-rules.cosine
  // guards zero norms), so `bestSim > leftSim` is a plain comparison; a tie stays in the parent.
  return best && bestSim > leftSim + margin ? best : "parent";
}

// ════════════════════════════════════════════════════════════════════════════
// 3. Split as Parent-Child
// ════════════════════════════════════════════════════════════════════════════

/**
 * Split an oversized section into parent + child (NOT two siblings).
 *
 * Algorithm:
 * 1. k-means with k=2 on member vectors
 * 2. Compute centroids for both clusters
 * 3. Determine parent based on config strategy:
 *    - "domain_centrality": cluster closer to domain centroid is parent
 *    - "size": larger cluster is parent
 * 4. Parent keeps original section ID, child gets new ID
 */
export function splitAsParentChild(
  section: Section,
  members: EntryWithVector[],
  domainCentroid: Vector,
  sections: Section[],
  config = SECTION_TREE,
): SplitResult {
  if (members.length < 2) {
    throw new Error("Cannot split section with fewer than 2 members");
  }

  // Run k-means with k=2
  const vectors = members.map((m) => m.vector);
  const { clusters, assignment } = kMeans2(vectors);

  // Split members into two groups
  const cluster0Members: EntryWithVector[] = [];
  const cluster1Members: EntryWithVector[] = [];

  for (let i = 0; i < members.length; i++) {
    if (assignment[i] === 0) {
      cluster0Members.push(members[i]);
    } else {
      cluster1Members.push(members[i]);
    }
  }

  // Determine which cluster becomes parent
  let parentMembers: EntryWithVector[];
  let childMembers: EntryWithVector[];

  if (config.splitParentStrategy === "domain_centrality") {
    const sim0 = cosine(clusters[0], domainCentroid);
    const sim1 = cosine(clusters[1], domainCentroid);
    if (sim0 >= sim1) {
      parentMembers = cluster0Members;
      childMembers = cluster1Members;
    } else {
      parentMembers = cluster1Members;
      childMembers = cluster0Members;
    }
  } else {
    // "size" strategy
    if (cluster0Members.length >= cluster1Members.length) {
      parentMembers = cluster0Members;
      childMembers = cluster1Members;
    } else {
      parentMembers = cluster1Members;
      childMembers = cluster0Members;
    }
  }

  // Create child section
  const childId = mkSectionId(
    section.domain,
    childMembers.map((m) => m.entryId),
    new Set(sections.map((x) => String(x.id))),
  );
  const today = new Date().toISOString().split("T")[0];

  const childSection: Section = {
    id: childId,
    domain: section.domain,
    parent: section.id,
    depth: section.depth + 1,
    label: `${section.label}-child` as any,
    title: "",
    centroid: computeCentroid(childMembers.map((m) => m.vector)),
    memberCount: childMembers.length,
    childIds: [],
    summary: "",
    summaryHash: "",
    dirty: true,
    memberCountAtLastLabel: 0,
    created: today as any,
    updated: today as any,
  };

  // Build reassignment map
  const reassignment = new Map<string, SectionId>();
  for (const member of childMembers) {
    reassignment.set(member.entryId, childId);
  }

  return {
    parentMembers,
    childSection,
    childMembers,
    reassignment,
  };
}

// ════════════════════════════════════════════════════════════════════════════
// 4. Check Invariants
// ════════════════════════════════════════════════════════════════════════════

/**
 * Post-mutation health check. Returns a list of violations with suggested fixes.
 *
 * Checks:
 * 1. Weight inversion: parent must have >= child's total entries
 * 2. Singleton roots: root sections below minRootRatio of domain entries
 * 3. Empty sections: sections with 0 members and 0 children
 */
export function checkInvariants(
  sections: Section[],
  domain: string,
  sectionMembers: Map<string, EntryWithVector[]>,
  totalDomainEntries: number,
  config = SECTION_TREE,
): Violation[] {
  const violations: Violation[] = [];

  // Build a map of section ID to section for quick lookup
  const sectionMap = new Map<string, Section>();
  for (const s of sections) {
    sectionMap.set(s.id, s);
  }

  // Helper to get total entries (recursive)
  function getTotalEntries(sectionId: SectionId): number {
    const section = sectionMap.get(sectionId);
    if (!section) return 0;

    let total = sectionMembers.get(sectionId)?.length ?? 0;
    for (const childId of section.childIds) {
      total += getTotalEntries(childId);
    }
    return total;
  }

  // 1. Check weight inversion
  for (const section of sections) {
    const parentTotal = getTotalEntries(section.id);
    for (const childId of section.childIds) {
      const childTotal = getTotalEntries(childId);
      if (parentTotal < childTotal) {
        violations.push({
          type: "weight_inversion",
          section: section.id,
          parent: section.id,
          child: childId,
        });
      }
    }
  }

  // 2. Check singleton roots
  const roots = sections.filter((s) => s.parent === null && s.domain === domain);
  const minRootEntries = totalDomainEntries * config.minRootRatio;

  for (const root of roots) {
    const rootEntries = getTotalEntries(root.id);
    if (rootEntries < minRootEntries) {
      // Find nearest neighbor among other roots
      let nearestNeighbor: SectionId | null = null;
      let bestSim = -1;

      for (const other of roots) {
        if (other.id !== root.id) {
          const sim = cosine(root.centroid, other.centroid);
          if (sim > bestSim) {
            bestSim = sim;
            nearestNeighbor = other.id;
          }
        }
      }

      if (nearestNeighbor) {
        violations.push({
          type: "singleton_root",
          section: root.id,
          nearestNeighbor,
        });
      }
    }
  }

  // 3. Check empty sections
  for (const section of sections) {
    const memberCount = sectionMembers.get(section.id)?.length ?? 0;
    if (memberCount === 0 && section.childIds.length === 0) {
      violations.push({
        type: "empty",
        section: section.id,
      });
    }
  }

  return violations;
}

// ════════════════════════════════════════════════════════════════════════════
// Utilities
// ════════════════════════════════════════════════════════════════════════════

/** Deterministic section id: hash of the member ids (salted on a collision). */
function mkSectionId(domain: DomainId, memberIds: string[], taken: Set<string>): SectionId {
  let parts = memberIds;
  let id = hashSectionId(domain, parts);
  for (let i = 0; taken.has(id); i++) id = hashSectionId(domain, [...memberIds, `~${i}`]);
  taken.add(id);
  return id as unknown as SectionId;
}

/** Simple k-means with k=2. */
function kMeans2(
  vectors: Vector[],
  maxIter: number = 10,
): {
  clusters: [Vector, Vector];
  assignment: number[];
} {
  if (vectors.length < 2) {
    const centroid = vectors.length === 1 ? vectors[0] : new Array(768).fill(0);
    return {
      clusters: [centroid, centroid],
      assignment: vectors.map(() => 0),
    };
  }

  const dim = vectors[0].length;
  const n = vectors.length;

  // Initialize: pick two random vectors as initial centroids
  // Seeded from the data, so the same members always split the same way.
  const rand = rng(hashSeed(n, ...vectors.map((v) => (v[0] ?? 0).toFixed(6))));
  const idx0 = Math.floor(rand() * n);
  let idx1 = Math.floor(rand() * n);
  for (let guard = 0; idx1 === idx0 && n > 1 && guard < 50; guard++) {
    idx1 = Math.floor(rand() * n);
  }
  if (idx1 === idx0) idx1 = (idx0 + 1) % n;

  let centroids: [Vector, Vector] = [vectors[idx0], vectors[idx1]];
  let assignment = new Array(n).fill(0);

  // Iterate
  for (let iter = 0; iter < maxIter; iter++) {
    let changed = false;

    // Assign each vector to nearest centroid
    for (let i = 0; i < n; i++) {
      const sim0 = cosine(vectors[i], centroids[0]);
      const sim1 = cosine(vectors[i], centroids[1]);
      const newAssignment = sim0 >= sim1 ? 0 : 1;
      if (assignment[i] !== newAssignment) {
        assignment[i] = newAssignment;
        changed = true;
      }
    }

    if (!changed) break;

    // Recompute centroids
    const cluster0 = vectors.filter((_, i) => assignment[i] === 0);
    const cluster1 = vectors.filter((_, i) => assignment[i] === 1);

    if (cluster0.length > 0) {
      centroids[0] = computeCentroid(cluster0);
    }
    if (cluster1.length > 0) {
      centroids[1] = computeCentroid(cluster1);
    }
  }

  return { clusters: centroids, assignment };
}
