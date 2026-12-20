/**
 * Ledger events — the single append-only source of truth.
 *
 * Clusters, the registry, aliases, and subscriptions are ALL pure projections
 * of this log (see librarian/ledger.ts foldRegistry). This
 * mirrors the memory package's observation ledger + foldLedger pattern.
 */
import { z } from "zod";

/** The code-decided routing outcome for a contribution. */
export const RouteKindSchema = z.enum([
  "merge_known", // alias → existing entry, no LLM
  "merge_near", // embedding > duplicate threshold, no LLM
  "maybe_conflict", // high similarity + content diff → oracle:contradict
  "create", // no match
  "unclassified", // weak domainHint → oracle:classify
]);
export type RouteKind = z.infer<typeof RouteKindSchema>;

export const EntryActionSchema = z.enum(["create", "merge", "supersede"]);
export type EntryAction = z.infer<typeof EntryActionSchema>;

/** How the sweep routed a contribution: the RoutingRecord fields a receipt carries (sweep.ts), minus the overflow detail. */
export const DecisionRoutingSchema = z.object({
  route: z.enum(["alias", "anchor", "similarity", "new"]),
  /** Top-3 similarity candidates, best first. */
  candidates: z.array(z.object({ id: z.string(), score: z.number() })),
  band: z.string().optional(),
  subject: z.object({ match: z.string(), valid: z.boolean(), reason: z.string().optional() }).optional(),
  confirm: z
    .object({ candidate: z.string(), score: z.number(), merge: z.boolean(), valid: z.boolean(), reason: z.string().optional() })
    .optional(),
  /** The entry written. */
  target: z.string().optional(),
  warning: z.string().optional(),
});
export type DecisionRouting = z.infer<typeof DecisionRoutingSchema>;

/** What the curator decided for one contribution. `unchanged`: a merge the contribution agreed with (no entry text written). */
export const DecisionOutcomeSchema = z.enum(["create", "merge", "unchanged", "reject", "parked", "unclassified"]);
export type DecisionOutcome = z.infer<typeof DecisionOutcomeSchema>;

/** The decision summary shared by the ledger `decision` event and the sweep_item event. */
export const DecisionSummarySchema = z.object({
  outcome: DecisionOutcomeSchema,
  /** The resulting entry (create / merge / unchanged). */
  entryId: z.string().optional(),
  /** Why (reject / parked / unclassified). */
  reason: z.string().optional(),
  routing: DecisionRoutingSchema.optional(),
});
export type DecisionSummary = z.infer<typeof DecisionSummarySchema>;

const base = { id: z.string(), at: z.string() };

export const KbEventSchema = z.discriminatedUnion("t", [
  z.object({
    ...base,
    t: z.literal("contribution"),
    from: z.string(),
    denTopicId: z.string(),
    hash: z.string(),
    prevHash: z.string().nullable(),
    domainHint: z.string(),
  }),
  /**
   * The curator's decision for one contribution (create, merge, unchanged, reject, parked, unclassified). Older ledgers have none;
   * older readers skip it, and no fold or `seenHashes` counts it (only `contribution` marks a hash seen).
   *
   * Reading rules for consumers:
   *  - A hash can legitimately get several decisions over time: parked now, then create/merge after an unpark. Take the LATEST
   *    decision per (from, denTopicId, hash).
   *  - create / merge / unchanged are appended in the same batch as the item's `contribution` event. reject, unclassified and
   *    parked are appended on their own, AFTER the receipt / `_processed` move / park (so a crash in between leaves no decision:
   *    best-effort, and a failing append never fails the item).
   *  - An item that already has its create/merge decision and is parked afterwards (receipt or move threw) gets no second one.
   *  - The duplicate path (the hash was already seen and the file is simply retired) emits NO decision: the hash already has one.
   *  - A split-out second subject is a contribution of its own (denTopicId `<topic>~split-...`) with its own decision.
   *  - Infrastructure errors and retryable skips are not outcomes and write nothing.
   */
  z.object({
    ...base,
    t: z.literal("decision"),
    from: z.string(),
    denTopicId: z.string(),
    hash: z.string(),
    ...DecisionSummarySchema.shape,
  }),
  z.object({
    ...base,
    t: z.literal("routed"),
    contribution: z.string(),
    kind: RouteKindSchema,
    target: z.string().optional(),
  }),
  z.object({
    ...base,
    t: z.literal("entry_written"),
    entryId: z.string(),
    canonicalId: z.string(),
    action: EntryActionSchema,
    runId: z.string().optional(),
  }),
  /** An entry was removed from the KB on purpose. Drops it from its registry
   *  topic; a topic left with no entries is dropped with its aliases. */
  z.object({
    ...base,
    t: z.literal("entry_retired"),
    entryId: z.string(),
    reason: z.string().optional(),
    /** Entries that replaced this one, first = primary. Absent on old events
     *  (fall back to the reason wording); `[]` = retired with no replacement. */
    survivors: z.array(z.string()).optional(),
    runId: z.string().optional(),
    /** Who did it, for an owner management action (work-wolfpack-O8OuSQ8). Absent on curator events. */
    actor: z.string().optional(),
  }),
  /**
   * An owner management action on one entry (retire, move, delete, restore): the audit line. `actor` is the owner device or wolf from the
   * token, `reason` is required, `revision` names the file that restores the prior text (`versions/<id>/<name>.md` or `retired/<id>.md`).
   * Folds ignore it (retire's own `entry_retired` carries the registry effect).
   */
  z.object({
    ...base,
    t: z.literal("entry_managed"),
    action: z.enum(["retire", "move", "delete", "restore"]),
    entryId: z.string(),
    domain: z.string(),
    actor: z.string().min(1),
    reason: z.string().min(1),
    revision: z.string().optional(),
    /** move: the section it went to, or (to another workspace) the new id. */
    to: z.string().optional(),
    /** move to another workspace, on the NEW id: the old id. */
    from: z.string().optional(),
  }),
  z.object({
    ...base,
    t: z.literal("rejected"),
    contribution: z.string(),
    reason: z.string(),
  }),
  z.object({
    ...base,
    t: z.literal("aliased"),
    wolf: z.string(),
    denTopicId: z.string(),
    canonicalId: z.string(),
    hash: z.string(),
    /** Claim-level dedupe: hash of the merged body, normalized (lowercase, whitespace collapsed). Absent on old events. */
    bodyHash: z.string().optional(),
    /** Same, with digits stripped too: equal shape and different bodyHash means the same claim with new figures. */
    bodyShapeHash: z.string().optional(),
  }),
  z.object({
    ...base,
    t: z.literal("clustered"),
    contribution: z.string(),
    clusterId: z.string(),
    seeded: z.boolean(),
  }),
  z.object({
    ...base,
    t: z.literal("crystallized"),
    clusterId: z.string(),
    canonicalId: z.string(),
    domain: z.string(),
    subcategory: z.string(),
  }),
  z.object({
    ...base,
    t: z.literal("subscribed"),
    wolf: z.string(),
    canonicalId: z.string(),
  }),
  // legacy: the feed was removed; kept so historical ledgers still parse.
  z.object({
    ...base,
    t: z.literal("fed"),
    wolf: z.string(),
    canonicalId: z.string(),
    entryId: z.string(),
  }),
  z.object({
    ...base,
    t: z.literal("section_created"),
    sectionId: z.string(),
    domain: z.string(),
    parent: z.string().nullable(),
    label: z.string(),
  }),
  z.object({
    ...base,
    t: z.literal("section_split"),
    sectionId: z.string(),
    parentId: z.string(),
    childIds: z.array(z.string()),
  }),
  z.object({
    ...base,
    t: z.literal("section_removed"),
    /** An emptied section was dropped (a retire left it with no entries and no child sections). */
    sectionId: z.string(),
    domain: z.string(),
  }),
  z.object({
    ...base,
    t: z.literal("entry_placed"),
    entryId: z.string(),
    sectionId: z.string(),
    basis: z.enum(["routed", "curator-pinned", "crystallized", "declared"]),
    fit: z.number(),
  }),
  z.object({
    ...base,
    t: z.literal("sections_replaced"),
    /** A rebuild replaced this domain's whole tree with this snapshot. */
    domain: z.string(),
    sections: z.array(z.record(z.string(), z.unknown())),
  }),
  z.object({
    ...base,
    t: z.literal("section_crystallized"),
    sectionId: z.string(),
    parentId: z.string(),
    entryIds: z.array(z.string()),
    cohesion: z.number(),
  }),
]);

export type KbEvent = z.infer<typeof KbEventSchema>;
