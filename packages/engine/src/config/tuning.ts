/**
 * tuning.ts — NUMERIC KNOBS (editable configuration).
 *
 * Every threshold, weight, and parameter the deterministic engine uses, in one
 * place, so you can tune behavior as you see what works — without touching logic.
 * Nothing here is an LLM decision; these are the code-owned dials.
 *
 * Pair with: vocab.ts (what the LLM may choose) and prompts.ts (how it's asked).
 */

/** Local embedding model (served by Ollama where the librarian runs). */
export const EMBED = {
  /** Overridable via WOLFPACK_EMBED_URL. */
  baseUrl: "http://localhost:11434",
  /** Overridable via WOLFPACK_EMBED_MODEL. Changing it forces a cache rebuild. */
  model: "nomic-embed-text",
  /** Max chars of (title+body) fed to the embedder. */
  inputMaxChars: 4000,
} as const;

/**
 * Sweep pacing. The sweep tick runs every minute (the harness timer on a VPS
 * librarian, a launchd job on a local Mac); each tick processes exactly one
 * contribution (oldest first), so the next one is picked up within a minute and
 * one tick can never exhaust the server (LLM calls, memory, runtime, rate
 * limits). That contribution gets the whole tick budget.
 */
export const SWEEP = {
  /**
   * Merge-or-create decision on title+summary embeddings (nomic with
   * search_document/search_query prefixes). Calibrated on 58 labelled sweep
   * decisions (/tmp/embed-eval, config C3: top-1 87%, mean cosine of the
   * correct entry .829 vs .734 for the hardest wrong one):
   *  - top-1 < mergeLow  → create (no labelled merge scored below .695);
   *  - top-1 ≥ mergeHigh and (top-1 − top-2) ≥ mergeMargin → merge, no LLM
   *    (the highest wrong top-1 was .892, so .90 leaves zero errors outside
   *    the band on the eval set);
   *  - otherwise a fast-tier LLM picks among the top-3 or says "new".
   * On the eval set the band covers 43/58 (74%) of decisions; mergeHigh .85
   * would cut that to 35/58 (60%) at the cost of one wrong auto-merge.
   * The ALIAS (den topic → entry) is still the primary identity.
   */
  mergeLow: 0.69,
  mergeHigh: 0.9,
  mergeMargin: 0.03,
  /**
   * A create whose nearest entry scored at least this (or that distill hinted)
   * gets one more look with both full bodies before it is allowed to create.
   */
  nearMissScore: 0.8,
  /** Candidates (best first) shown to the LLM subject check. */
  mergeCandidates: 3,
    /** Failed attempts (across ticks) before a contribution is parked. */
  maxAttempts: 3,
  /** Time budget for a tick's one contribution: past it the item is retried
   *  once, then parked, so a tick always ends (and writes its ledger).
   *  Merge threshold: 600s * 0.6 / 15ms = 24,000 chars. */
  runBudgetMs: 600_000,
  /** Times a contribution may run over its budget and be retried; the next
   *  overrun parks it. */
  budgetRetries: 1,
  /** Outage backoff: first delay after an infra failure; doubles per
   *  consecutive failed tick (1m, 2m, 4m, 8m) up to the cap. */
  backoffBaseMs: 60_000,
  backoffMaxMs: 900_000,
  /** Timeout for one Ollama embedding call, so a hung server can't hold a tick. */
  embedTimeoutMs: 30_000,
  /** Ollama keep_alive sent with each embedding call, so the model stays loaded across a curator burst (ticks ~60 s apart; host default is 30s). */
  embedKeepAlive: "5m",
} as const;

/**
 * Hierarchical section tree mechanics (KB v2). Controls how entries are placed
 * into the single-parent section backbone, when sections split on overflow, and
 * when novel clusters crystallize into new sections from _unplaced.
 */
export const HIERARCHY = {
  /** Below this cosine to any child centroid → park in _unplaced. */
  fitThreshold: 0.78,
  /** Section under this count → fold back into parent. */
  mergeBelow: 3,
  /** Cap tree descent depth. */
  maxDepth: 4,
  /** Max child summaries fed into a section-summary LLM call (bounded context). */
  maxChildSummaries: 12,
} as const;

/**
 * SECTION TREE ALGORITHM
 *
 * Controls how the knowledge base section hierarchy is built, maintained, and
 * rebalanced. The tree serves as a navigable taxonomy: entries are leaves,
 * sections are internal nodes, and the root is the domain itself.
 *
 * The algorithm has two modes:
 *
 * 1. FULL REBUILD (agglomerative bottom-up)
 *    Triggered by a rebuild or when drift exceeds threshold.
 *    Starts with each entry as its own cluster, merges the most similar pair
 *    repeatedly until target root count is reached. The merge history becomes
 *    the tree hierarchy — early merges are leaf sections, late merges are roots.
 *    Produces weight-correct trees (parents always heavier than children).
 *
 * 2. INCREMENTAL PLACEMENT (recursive descent + split)
 *    Runs every sweep when new entries arrive. Descends the tree from root,
 *    choosing the child with highest centroid similarity at each level. Stops
 *    when the entry's abstraction level matches its siblings. If a section
 *    overflows, splits into parent (larger/more general) + child (smaller/
 *    more specific) rather than two siblings.
 *
 * INVARIANTS checked after every mutation:
 *   - Weight: total_entries(parent) >= total_entries(child)
 *   - Singleton roots: no root section below minRootRatio of domain entries
 *
 * SECTION NAMING:
 *   - Depth 0-2: LLM-generated, weighted by child entry count
 *   - Depth 3+: auto-generated from member entry titles (no LLM cost)
 *   - Parent titles are weighted generalizations — a 50-entry child
 *     contributes 50x more to the parent's name than a 1-entry child
 */
export const SECTION_TREE = {

  /**
   * Kill switch for ancestor repair in the live sweep (work-wolfpack-JuiR9G5): default on. Turn it off without a deploy with the
   * env var KB_ANCESTOR_REPAIR=off (or 0/false) on the hub process; the code default stays true.
   */
  ancestorRepair: true,

  // ── Placement: recursive descent ──────────────────────────────────────

  /**
   * Abstraction scores by entry kind.
   * Controls how deep an entry is placed. Lower = stays shallow (general),
   * higher = descends deep (specific). The score is compared against
   * normalized depth (node.depth / tree.maxDepth).
   *
   * Example: an `architecture` entry (0.15) stops at the top 15% of the tree.
   * A `fact` entry (0.9) descends to the bottom 10%.
   */
  abstractionByKind: {
    architecture: 0.15,
    overview: 0.20,
    reference: 0.25,
    decision: 0.40,
    process: 0.50,
    product: 0.50,
    policy: 0.55,
    changelog: 0.70,
    incident: 0.80,
    fact: 0.90,
  } as Record<string, number>,

  /**
   * Default abstraction score when entry kind is not in the map.
   * 0.5 = middle of the tree.
   */
  defaultAbstraction: 0.50,

  /**
   * Maturity adjustment. Multiplied against abstraction score.
   * Established entries get placed with more confidence (score unchanged).
   * Stubs are pushed slightly deeper (higher score = deeper) to avoid
   * polluting shallow sections with incomplete knowledge.
   */
  maturityMultiplier: {
    established: 1.0,
    forming: 1.0,
    stub: 1.15,
  } as Record<string, number>,

  // ── New section creation (outlier detection) ──────────────────────────

  /**
   * Minimum cosine similarity to any existing root section centroid.
   * Below this = entry is an outlier that doesn't fit anywhere.
   * Outliers accumulate in the unplaced pool until they can crystallize.
   *
   * Scales with domain maturity: as sections become denser, this threshold
   * rises because the domain's topics are well-covered.
   */
  isolationThreshold: 0.65,

  // ── Splitting (section overflow) ──────────────────────────────────────

  /**
   * When a section exceeds this many entries, split into parent + child.
   * The larger cluster stays as parent, smaller becomes child.
   */
  splitThreshold: 8,

  /**
   * Maximum children per section. When a section has more children than
   * this, group them into intermediate sub-sections via k-means on
   * children centroids. Keeps the tree navigable (Miller's number: 3-7).
   *
   * k = ceil(numChildren / maxChildrenPerSection)
   *
   * The rebuild planner no longer wraps wide parents (no cap-wrapper sections); there this is a
   * soft notify threshold. The hard width is `hardMaxChildren`.
   */
  maxChildrenPerSection: 6,

  /** Rebuild planner: a parent never keeps more child sections than this; the smallest split under it is undone. */
  hardMaxChildren: 12,

  // Rebuild planner split rules (work-wolfpack-Fs0BlY6). Proposals, kept as named constants to tune.
  /**
   * A split must cover at least this share of the section's members. The LLM path measures it after leftovers join their
   * closest group; the k-means fallback has no join step, so it measures the share of members in a surviving group.
   */
  minCoverage: 0.7,
  /** A split needs at least this many coherent groups. */
  minCoherentGroups: 3,
  /** Planner depth limit: roots are depth 0 and route.ts descends only while depth < maxDepth, so no section is created at depth >= maxDepth. */
  maxDepth: 4,

  /**
   * When splitting, how to choose which cluster becomes the parent:
   * - "domain_centrality": cluster whose centroid is closer to the domain
   *   centroid becomes parent (more general = parent). Preferred.
   * - "size": larger cluster becomes parent. Simpler fallback.
   */
  splitParentStrategy: "domain_centrality" as "domain_centrality" | "size",

  /**
   * Minimum members on the smaller side of a post-split. If a split would
   * produce a side with fewer than this, the section is left as a leaf
   * even if it exceeds splitThreshold. Prevents imbalanced splits
   * (8+1, 8+2) that just orphan a semantic outlier under a fresh wrapper.
   *
   * Rule of thumb: splitThreshold / 3 (so 3 at splitThreshold=8).
   */
  splitMinBalance: 3,

  // ── Singleton absorption ──────────────────────────────────────────────

  /**
   * Root sections with fewer than this fraction of total domain entries
   * are absorbed into their nearest centroid neighbor.
   *
   * At 60 entries: 0.05 * 60 = 3 entry minimum per root section.
   * At 600 entries: 0.05 * 600 = 30 entry minimum.
   * Scales naturally with domain growth.
   */
  minRootRatio: 0.05,

  /**
   * After the singleton-root absorb pass, any two roots whose centroids
   * exceed this cosine similarity are collapsed into one — the smaller
   * becomes a child of the larger. Catches cases where two roots are
   * semantically overlapping (e.g. "Pi-Durable Infrastructure" and
   * "Pi Durable Integration") but both independently clear minRootRatio.
   *
   * Set high (0.92+) because within a single domain, all centroids are
   * naturally similar — only merge truly redundant pairs. The pass also
   * respects a root-count floor derived from rootCountFactor so it never
   * collapses more than needed to reach the target root count.
   */
  rootMergeSimilarity: 0.92,

  // ── Wrapper collapse ───────────────────────────────────────────────

  /**
   * If a grouping section (0 direct entries) has one child containing at
   * least this fraction of all descendant entries, the wrapper is removed
   * and its children promoted to the wrapper's parent. Prevents redundant
   * "wrapper named after its dominant child" chains.
   */
  dominantChildThreshold: 0.80,

  // ── Centroid recalculation (drift detection) ──────────────────────────

  /**
   * Recalculate all section centroids when the fraction of entries that
   * have been added, retired, or moved since last recalculation exceeds
   * this threshold.
   *
   * At 60 entries: triggers after 6 mutations.
   * At 600 entries: triggers after 60 mutations.
   * Prevents stale centroids from accumulating placement errors.
   */
  driftRecalcThreshold: 0.10,

  // ── Naming ────────────────────────────────────────────────────────────

  /**
   * Maximum tree depth at which sections get LLM-generated titles.
   * Sections deeper than this get auto-titles from member entry titles.
   * Controls LLM cost during rebuilds.
   *
   * Depth 0 = root sections, depth 1 = first-level children, etc.
   */
  llmNamingMaxDepth: 4,

  // ── Full rebuild ──────────────────────────────────────────────────────

  /**
   * Target number of root sections as a fraction of sqrt(total_entries).
   * Agglomerative merge stops when this many clusters remain.
   *
   * At 60 entries: sqrt(60) * 0.8 ≈ 6 root sections.
   * At 600 entries: sqrt(600) * 0.8 ≈ 20 root sections.
   * At 5000 entries: sqrt(5000) * 0.8 ≈ 57 root sections.
   */
  rootCountFactor: 0.8,

  // ── Shared tree rules (rebuild now, incremental repair later) ─────────
  rules: {
    /** Soft target range of children/entries per node (not enforced). */
    softMin: 5,
    softMax: 8,
    /** A section is only considered for a split above this many entries. */
    splitAbove: 10,
    /** Every split group needs at least this many entries. */
    minGroup: 3,
    /** Candidate k range for a split (widened for large n, see maxKFor). */
    kMin: 2,
    kMax: 5,
    /** k-means++ restarts. */
    nInit: 20,
    /** Permutation-null replicates and the p-value a split must beat. */
    nullReplicates: 100,
    /**
     * Largest section the k-means comparison line in a rebuild proposal is computed for. The diagnostic runs the full chooseSplit
     * (k up to maxKFor, nullReplicates fits per k, silhouettes), which for a 276-member root took 19+ minutes on one core and
     * blocked hubd's event loop. Above this the proposal says it was skipped; the split decision never depends on it.
     */
    diagnosticsMaxMembers: 60,
    nullAlpha: 0.05,
    /** Seed/bootstrap stability: mean ARI between re-clusterings must reach this. */
    minAri: 0.7,
    stabilityRuns: 60,
    /** An entry whose silhouette is below this is a leftover (stays in the parent). */
    leftoverSilhouette: 0,
    /** A move needs the best other section to beat the own (leave-one-out) one by this much. */
    misplacedMargin: 0.05,
    /** Rebuild refinement proposes a move only when the best other section beats the own one by this much (the sweep keeps misplacedMargin). */
    moveMargin: 0.10,
    /** Rebuild shape: a lone domain root with section children is dissolved; its children become roots and its direct entries move to the nearest of them. Applies only when the domain has exactly one root. */
    dissolveEmptyRoot: true,
    /** Rebuild shape: a top-level section with fewer entries than this (subtree) folds under the nearest big top-level section... */
    minTopLevel: 12,
    /** ...when its centroid cosine to that section is at least this. */
    foldFloor: 0.6,
    /** LLM-proposed split: a category survives with at least this share of leave-one-out-coherent members (and >= minGroup of them). */
    llmMinCoherence: 0.7,
    /** At most this many categories are taken from one LLM answer (the prompt asks for 2-5); further ones are ignored and their members become leftovers. */
    llmMaxCategories: 5,
    /** A partly coherent category (below llmMinCoherence) is kept only when at least this share of what was proposed is coherent: 3 coherent members out of 30 proposed is not a group. */
    llmMinPartialShare: 0.3,
    /** Across the first pass and the leftover pass together, at most this many groups come out of one section. */
    llmMaxCategoriesTotal: 8,
    /** After a validated LLM partition, a leftover joins its closest kept group (see joinLeftovers). False = leftovers stay in the parent. */
    joinLeftovers: true,
    /** A joining leftover needs at least this cosine to the group centroid (centred vectors), on top of the group's own weakest-member bar. */
    joinFloor: 0.05,
    /** ...and must beat the runner-up group by at least this much (skipped with a single kept group). */
    joinMargin: 0.01,
    /** Child label restating the parent: token Jaccard at or above this. */
    restateJaccard: 0.6,
    /** A rebuilt section reuses an old section's id/title/summary at or above this member overlap. */
    reuseJaccard: 0.5,
    /** ...and also keeps its title and summary at or above this; between the two it keeps the id and is re-named. */
    reuseKeepLabelJaccard: 0.7,
    /**
     * Ancestor repair (work-wolfpack-JuiR9G5). An ancestor is re-judged when its subtree has grown by this share since it
     * was last judged (0.25 = a quarter more entries). Lower = more LLM calls, higher = slower repairs.
     */
    ancestorGrowth: 0.25,
    /** At most this many ancestors are re-judged per insert (deepest first), which bounds the LLM calls of one insert. */
    ancestorMaxJudges: 2,
    /** At most this many ancestor judgements (LLM calls) in one whole sweep, whatever the number of inserts. */
    ancestorMaxJudgesPerSweep: 4,
    /**
     * Depth-weighted stability: restructuring near the root needs a stronger signal. With w = 1 at a root and 0 at the deepest
     * level that may split, the bars are: size above splitAbove*(1 + w*depthSplitAboveExtra), minGroup + round(w*depthMinGroupExtra),
     * llmMinCoherence raised towards depthMaxCoherence, and a coverage raised from minCoverage towards depthMaxCoverage.
     */
    depthSplitAboveExtra: 1,
    depthMinGroupExtra: 2,
    depthMaxCoherence: 0.95,
    depthMaxCoverage: 0.95,
    /**
     * Guard against stable-but-wrong upper levels: a section whose best k-means silhouette (centred vectors, k up to kMax, checked for
     * sections of at most diagnosticsMaxMembers) reaches this is judged with the leaf-level bars, whatever its depth.
     */
    incoherentSilhouette: 0.6,
    /** Fixed base seed (combined with a hash of the member ids). */
    seed: 1337,
  },

} as const;

/**
 * Crawl pipeline size budgets. Caps the LLM-generated body of each crawl
 * topic so a bloated source never flows straight into the KB as a 20k+ entry.
 *
 *  - bodyTargetChars: soft target surfaced in the consolidation prompt.
 *  - bodyMaxChars:    hard cap enforced by CrawlTopicSchema; overflow triggers
 *                     the engine's self-correcting retry loop.
 */
export const CRAWL = {
  bodyTargetChars: 5000,
  bodyMaxChars: 8000,
} as const;

/**
 * Context digest (DESIGN — see kb/shared/schemas/digest.ts). How much of the
 * pack's existing knowledge the librarian briefs a wolf with at consolidation time.
 * Keep lean: summaries, not bodies. Selection is title/keyword match wolf-side
 * (no embeddings needed there).
 */
export const DIGEST = {
  /** Max canonical KB topics included in a domain digest. NOT the session-topic cap: that is
   *  `memory.consolidation.maxTopics`, whose one default (40) is DEFAULT_CONSOLIDATION in wolfconfig/schema.ts. */
  maxTopics: 60,
  /** Max topics actually injected into a single consolidation prompt (the
   *  relevant subset for the topics being consolidated). */
  maxPrimedTopics: 8,
  /** Include the gap list once the health loop lands. */
  includeGaps: false,
} as const;

