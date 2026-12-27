import { z } from "zod";
import { IsoSchema } from "../iso.js";
import { ConsolidateResponseSchema } from "./actions.js";

// -------------------------------------------------- memory read resources

/** `live`/`sandbox`: running (against the live roots / a dev-root snapshot). `inert`: loaded but gated off. `off`: not loaded or disabled. */
export const MemoryStateSchema = z.enum(["live", "sandbox", "inert", "off"]);
export type MemoryState = z.infer<typeof MemoryStateSchema>;

/** A den or session topic in a listing: metadata only (the body comes from the topic resource). */
export const MemoryTopicRefSchema = z.object({
  id: z.string(),
  title: z.string(),
  summary: z.string(),
  /** Frontmatter `updated` as written ("" when the file has none). */
  updated: z.string(),
  domain: z.string().optional(),
});
export type MemoryTopicRef = z.infer<typeof MemoryTopicRefSchema>;

export const MemoryPoolStatusSchema = z.object({
  /** Observations waiting in the pool. */
  count: z.number().int().nonnegative(),
  tokens: z.number().int().nonnegative(),
  /** Pool tokens at which consolidation runs. */
  consolidateAtTokens: z.number().int().nonnegative(),
  /** Pool tokens a consolidation leaves behind. */
  poolTarget: z.number().int().nonnegative(),
  trigger: z.enum(["threshold", "timer", "hybrid", "manual"]),
  /** Timer cadence ("4h"); applies to the timer and hybrid triggers. Absent from older wolfds. */
  interval: z.string().optional(),
});
export type MemoryPoolStatus = z.infer<typeof MemoryPoolStatusSchema>;

/** The last promote this wolfd saw finish or fail (tracked in memory from its event bus: null after a restart). */
export const LastPromoteSchema = z.object({
  jobId: z.string(),
  at: IsoSchema,
  result: z.enum(["finished", "failed"]),
  consolidated: z.number().int().nonnegative().optional(),
  contributions: z.number().int().nonnegative().optional(),
  /** One line; present when `result` is failed. */
  message: z.string().optional(),
});
export type LastPromote = z.infer<typeof LastPromoteSchema>;

/** The last manual consolidation this wolfd ran (in memory: null after a restart). */
export const LastConsolidateSchema = z.object({
  jobId: z.string(),
  at: IsoSchema,
  result: z.enum(["finished", "failed"]),
  counts: ConsolidateResponseSchema.optional(),
  /** One line; present when `result` is failed. */
  message: z.string().optional(),
});
export type LastConsolidate = z.infer<typeof LastConsolidateSchema>;

/** The work item a thread (its conversation family) is bound to. Title and kind are best effort (the Work API may be down). */
export const BoundWorkSchema = z.object({ workId: z.string(), title: z.string().optional(), kind: z.string().optional() });
export type BoundWork = z.infer<typeof BoundWorkSchema>;

/** `GET /v1/wolves/:name/memory`. When state is `inert`/`off` the pool is null and the lists are empty. */
export const MemoryStatusSchema = z.object({
  state: MemoryStateSchema,
  /** One line saying why memory is in this state. */
  reason: z.string(),
  pool: MemoryPoolStatusSchema.nullable(),
  sessionTopics: z.array(MemoryTopicRefSchema),
  denTopics: z.array(MemoryTopicRefSchema),
  lastPromote: LastPromoteSchema.nullable(),
  /** The promote job running in wolfd right now (absent: none). Lets a page that mounts mid-run show it. */
  promoting: z.object({ jobId: z.string() }).optional(),
  /** The manual consolidation running right now (absent: none). */
  consolidating: z.object({ jobId: z.string() }).optional(),
  /** The last manual consolidation (null/absent: none since start, or an older wolfd). */
  lastConsolidate: LastConsolidateSchema.nullable().optional(),
  /** `?thread=<id>`: that thread's bound work item; without it the home thread's. null = unbound. Absent on older servers. */
  bound: BoundWorkSchema.nullable().optional(),
  /** Saves that keep failing (consolidation or the Work API): how many groups, the oldest wait, the retry and the first message. Absent: none stuck, or an older wolfd. */
  pending: z
    .object({
      stuck: z.number().int().positive(),
      oldestAgeMs: z.number().nonnegative(),
      nextRetryInMs: z.number().nonnegative(),
      /** The highest try count among the stuck groups; with `message` it lets the banner name the real error after a few tries. */
      tries: z.number().int().positive().optional(),
      message: z.string().optional(),
    })
    .optional(),
});
export type MemoryStatus = z.infer<typeof MemoryStatusSchema>;

/** `GET /v1/wolves/:name/memory/topics/:id`: one topic with its body. `scope` says which store it came from. */
export const MemoryTopicSchema = MemoryTopicRefSchema.extend({
  scope: z.enum(["den", "session"]),
  body: z.string(),
  /** Den topics only. */
  related: z.array(z.string()).optional(),
  /** Den topics only: false = held back as private working memory, never emitted to the KB. */
  promotable: z.boolean().optional(),
});
export type MemoryTopic = z.infer<typeof MemoryTopicSchema>;

/**
 * One observation of the wolf's pool (`GET /v1/wolves/:name/memory/observations`). `work` / `feature` are the tags
 * the observation was captured under (absent: general, it feeds the den). `id` is stable for a pool entry across
 * reads (a hash of its recordedAt, timestamp and content, plus an ordinal when two entries are identical).
 */
export const MemoryObservationSchema = z.object({
  id: z.string(),
  /** When the observation was made (as the classifier stamped it). */
  timestamp: z.string(),
  /** When it was appended to the pool; the newest-first order uses it. */
  recordedAt: z.string().optional(),
  content: z.string(),
  /** Estimated tokens (the pool's own estimate: ceil(chars / 4)). */
  tokenCount: z.number().int().nonnegative(),
  domain: z.string().optional(),
  work: z.string().optional(),
  feature: z.string().optional(),
  /** Set on a tagged observation that stays pending: the Work API is unreachable or not configured, or the model failed. */
  blocked: z.enum(["work-api-unavailable", "consolidation-failed", "forbidden"]).optional(),
  /** The hub's own message when `blocked` is "forbidden" (e.g. "assigned to alpha; only alpha or the owner can change it"). */
  blockedMessage: z.string().optional(),
  /** The key (feature or work item) whose pending entry blocks this observation. */
  blockedKey: z.string().optional(),
  /** cause forbidden: the wolf the blocking item is assigned to, when known. */
  assignee: z.string().optional(),
});
export type MemoryObservation = z.infer<typeof MemoryObservationSchema>;

export const MemoryObservationsSchema = z.object({
  /** Newest first. */
  observations: z.array(MemoryObservationSchema),
  /** Cursor of the next page (additive, F9a); absent or null on the last page. */
  next: z.string().nullable().optional(),
  /** The pool's size, before `limit`. */
  total: z.number().int().nonnegative(),
  /** Pool-level: tagged observations are waiting because the Work API is unavailable. */
  blocked: z.literal("work-api-unavailable").optional(),
  /** Tagged observations waiting to be folded into a Record, and how long the oldest group has waited. */
  pending: z.object({ count: z.number().int().nonnegative(), oldestAgeMs: z.number().nonnegative().optional() }).optional(),
});
export type MemoryObservations = z.infer<typeof MemoryObservationsSchema>;

const nn = z.number().int().nonnegative();
const MemoryCounts = z.object({ pending: nn, archived: nn });

/** `GET /v1/wolves/:name/memory/tree`: observation counts per feature and task (archived: last 7 days). */
export const MemoryTreeSchema = z.object({
  features: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      stage: z.string().optional(),
      /** The item is archived (the flag; only present when true). */
      itemArchived: z.boolean().optional(),
      /** Observations tagged to the feature itself (not to one of its tasks). */
      own: MemoryCounts,
      tasks: z.array(
        z.object({ id: z.string(), title: z.string(), stage: z.string().optional(), itemArchived: z.boolean().optional(), pending: nn, archived: nn }),
      ),
    }),
  ),
  /** Tagged work whose item could not be fetched or has no feature. */
  other: z.array(z.object({ id: z.string(), pending: nn, archived: nn })),
  /** Untagged observations: still in the pool (pending) and promoted in the last 7 days (archived; absent from an older wolfd). */
  den: z.object({ pending: nn, archived: nn.optional() }),
});
export type MemoryTree = z.infer<typeof MemoryTreeSchema>;

/** One session topic as the Memory panel's Topics section lists it. */
export const MemoryTopicRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  bytes: nn,
  updated: z.string(),
  /** Threads (`thread:<id>`) and work ids whose notes fed the topic; `legacy` for a topic from before sources were tracked. */
  sources: z.array(z.string()),
  /** active: local and still being fed; promoted: sent to the KB, confirmed or not yet retired; held: failed distill (see `reason`); parked: the KB needs attention; retired: moved to retired/. */
  state: z.enum(["active", "promoted", "held", "parked", "retired"]),
  reason: z.string().optional(),
  keepLocal: z.boolean(),
  /** The KB entries a create/merge receipt confirmed, primary first. */
  entryIds: z.array(z.string()),
});
export type MemoryTopicRow = z.infer<typeof MemoryTopicRowSchema>;

/** `GET /v1/wolves/:name/memory/session-topics`: every live session topic plus the retired ones, and the byte budget. */
export const MemoryTopicsSchema = z.object({
  topics: z.array(MemoryTopicRowSchema),
  /** Cursor of the next page (additive, F9a); absent or null on the last page. */
  next: z.string().nullable().optional(),
  totalBytes: nn,
  capBytes: nn,
  /** Topics moved to retired/ (their KB entries are reloaded when an old thread resumes). */
  retired: z.array(MemoryTopicRowSchema),
});
export type MemoryTopics = z.infer<typeof MemoryTopicsSchema>;

/** `PUT /v1/wolves/:name/memory/topics/:id/keep-local` body and answer. */
export const KeepLocalBodySchema = z.object({ keepLocal: z.boolean() });
export const KeepLocalResponseSchema = z.object({ id: z.string(), keepLocal: z.boolean() });
export type KeepLocalResponse = z.infer<typeof KeepLocalResponseSchema>;

/** `GET /v1/wolves/:name/memory/tree/:workId`: the observations funnelling into one node. */
export const MemoryNodeObservationsSchema = z.object({
  id: z.string(),
  pending: z.array(z.object({ id: z.string(), content: z.string(), recordedAt: z.string().optional() })),
  /** Newest first, last 7 days. */
  archived: z.array(z.object({ id: z.string(), content: z.string(), at: z.string(), outcome: z.string(), target: z.string() })),
  /** The archived list was cut at `limit`. */
  truncated: z.boolean(),
});
export type MemoryNodeObservations = z.infer<typeof MemoryNodeObservationsSchema>;

/** One child of a feature, as much as a task graph needs. */
