/** produce-types — the input and result shapes of produceEntry / produceVerbatim. */
import type { ParsedContribution } from "@wolfpack/kb-store/shared";
import type { Entry, SectionId, Placement, RelationResolver, CuratorOverrides } from "@wolfpack/kb-core/knowledge";
import type { LintFinding } from "@wolfpack/kb-core/knowledge-lint";

export interface ProduceEntryInput {
  /** Contribution to process */
  contribution: ParsedContribution;
  /** Target domain */
  domain: string;
  /** Section placement (from router) */
  section: SectionId;
  placement: Placement;
  /** Entry id when merging/updating, or null for create */
  entryId?: string;
  /** Existing entry markdown for merge context */
  existingMarkdown?: string;
  /** `created` date of the entry being updated, kept on merge (read from
   *  existingMarkdown when not given). */
  existingCreated?: string;
  /** Resolver for proposed relations (embedding NN + id lookup) */
  resolve: RelationResolver;
  /** Curator overrides (optional) */
  overrides?: CuratorOverrides;
  /** Ids of every live entry (any domain): a `[[link]]` to anything else is a lint finding. */
  liveIds?: ReadonlySet<string>;
  /** The model may return a second subject as `overflow` (default true; the
   *  overflow's own produce passes false, so a split never recurses). */
  allowOverflow?: boolean;
  /** Maps `## Delivered` links to live entries: retired ids to their survivors, ids with none dropped. */
  resolveLinks?: (links: string[]) => string[];
  /** YYYY-MM-DD the contribution's facts date from; derived from the contribution when not given (see deriveOriginDate). */
  originDate?: string;
  /** YYYY-MM-DD the existing entry's facts were last known true (`factsAsOf:`); derived from existingMarkdown when not given (see factsAsOfOf). */
  entryFactsAsOf?: string;
  /** The alias route found the same claim with new figures: replace the figures in place, add nothing new. */
  updateInPlace?: boolean;
}

/** A second subject the model split out of the contribution, to be routed as its own contribution. */
export interface ProduceOverflow {
  title: string;
  summary: string;
  body: string;
}

export interface ProduceEntryResult {
  entry: Entry;
  action: "create" | "merge";
  /** Decision entries are never rewritten: the contribution agreed with the
   *  existing decision, so `entry` is a discarded draft and nothing is committed. */
  unchanged?: boolean;
  /** Id of the decision the new `entry` replaces (it also carries the relation). */
  supersedes?: string;
  /** History lines of the previous entry the model dropped and code restored. */
  historyRestored?: string[];
  /** Knowledge-lint outcome on the model's output. */
  lint?: { retried: boolean; sizePass?: boolean; before: LintFinding[]; after: LintFinding[]; oversizeChars?: number; strippedLinks?: string[] };
  /** A second subject for the sweep to route like a new contribution. */
  overflow?: ProduceOverflow;
  /** Near-duplicate paragraphs/bullets/History lines collapsed in code. */
  deduped?: string[];
  /** The contribution was older than the entry and the model changed the body: its body was discarded, only History lines were added. */
  olderGuard?: { discarded: true; historyAdded: string[] };
}
