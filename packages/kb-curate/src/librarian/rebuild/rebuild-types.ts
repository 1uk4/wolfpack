// split from rebuild.ts: pure move, no logic change.
import type { Engine } from "@wolfpack/engine";
import type { Section } from "@wolfpack/kb-core/knowledge";
import { labelSection, sectionSummary, type SectionMember } from "../sweep/summarize.js";

// ── types ────────────────────────────────────────────────────────────────────

export interface RebuildEntry {
  id: string;
  title: string;
  summary?: string;
  kind?: string;
  maturity?: string;
  vector: number[];
  /** The section the entry file points at now (for the diff in the proposal). */
  section?: string;
}

export interface RebuildState {
  sections: Section[];
  /** entryId → the section that holds it directly. */
  assignment: Map<string, string>;
}

export interface RebuildMove {
  id: string;
  title: string;
  from: string;
  to: string;
  own: number;
  better: number;
  /** The destination then judged the entry a leftover: it stays a direct entry of `to` (listed here, not under leftovers). */
  staysInParent?: boolean;
  /** A cross-section move the owner approved by entry id (approvedCrossMoves): applied although it leaves its top-level section. */
  crossApproved?: boolean;
}
/** A misplacement whose best target sits under a different top-level section: proposed, not applied (needs approval). */
type CrossMove = RebuildMove;
export interface RejectedSplit {
  sectionId: string;
  n: number;
  reason: string;
  detail?: Record<string, unknown>;
}

interface NamerContext {
  members: SectionMember[];
  depth: number;
  maxDepth: number;
  domain: string;
  parentTitle?: string;
  siblingSummaries: string[];
  /** Titles the answer must not restate (set when re-asking after a restating label). */
  forbidden?: string[];
  /** The title is already chosen (the LLM's split category name): only the summary is asked for. */
  fixedTitle?: string;
}
export type Namer = (ctx: NamerContext) => Promise<{ title: string; summary: string }>;

/** A small top-level section re-parented under the nearest big top-level section. */
export interface RebuildFold {
  id: string;
  title: string;
  into: string;
  intoTitle: string;
  /** Titles root to target (empty in old plan files). */ intoPath?: string[];
  cos: number;
}

export interface RebuildPlan {
  domain: string;
  /** Ids of lone domain roots removed (their children became roots; any direct entries moved to the nearest promoted section). */
  dissolved: string[];
  /** Small top-level sections folded under a big one (see TreeRules minTopLevel / foldFloor). */
  folds: RebuildFold[];
  entries: RebuildEntry[];
  state: RebuildState;
  moves: RebuildMove[];
  /** Proposed moves into another top-level section; applied only with applyCrossMoves. */
  crossMoves: CrossMove[];
  /** Approved cross-section move ids that matched no proposed move (nothing to apply: already fine, exempt, or not misplaced). */
  unmatchedApprovals: string[];
  /** Approved cross-section moves skipped because the source leaf would drop below minGroup. */
  blockedApprovals: Array<{ id: string; from: string }>;
  rejected: RejectedSplit[];
  /** Sections that split: entries that fit no group and stayed in the parent. */
  leftovers: Map<string, string[]>;
  /** child id → parent id for every section a gated split created (and kept). */
  splitChildren: Map<string, string>;
  unnamed: string[];
  /** Grouped (`group:`) entries → the holder entry whose section they follow. */
  grouped: Map<string, string>;
  /** Final ids of sections that kept an old section's id (by member overlap). */
  reused: Set<string>;
  /** Subset of `reused` that also kept the old title and summary (overlap >= reuseKeepLabelJaccard). */
  labelKept: Set<string>;
  /** New sections the namer could not name (fallback title): never kept as a split child. */
  noSubject: Set<string>;
  /** Every section the split rule looked at, in order, with the outcome. */
  judged: Array<{
    id: string;
    n: number;
    outcome: "split" | "kept" | "below-threshold" | "max-depth";
    /** Who proposed the grouping: the LLM (vectors validated it), k-means (fallback), or nobody. */
    source?: "llm" | "kmeans" | "none";
    /** Set when the LLM proposal failed and k-means decided instead. */
    fallbackReason?: string;
    /** The LLM proposal came from the split cache (the dry run the owner approved) rather than a fresh call. */
    cached?: boolean;
    /** Per-category coherence, doesn't-fit and k-means diagnostics, as proposal lines. */
    notes?: string[];
  }>;
  /** Initial titles from the LLM's category names (new split children). */
  initialTitles: Map<string, string>;
  /** How the plan started. */
  from: "current" | "scratch";
  /** Section count of the tree being replaced (for the collapse guard). */
  oldSectionCount?: number;
  /** Entry files present when the plan was made; the commit aborts if the directory differs. */
  fileIds?: string[];
}

/** The default namer: summary then title from the engine (confined calls). */
export function engineNamer(engine: Engine): Namer {
  return async (c) => {
    const summary = await sectionSummary(engine, c.members, { depth: c.depth, maxDepth: c.maxDepth });
    if (c.fixedTitle) return { title: c.fixedTitle, summary };
    const title = await labelSection(engine, summary, {
      sampleTitles: c.members.map((m) => m.title),
      depth: c.depth,
      maxDepth: c.maxDepth,
      parentTitle: c.parentTitle,
      siblingSummaries: c.siblingSummaries,
      domain: c.domain,
      forbiddenTitles: c.forbidden,
    });
    return { title, summary };
  };
}
