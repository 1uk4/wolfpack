/**
 * work.ts — the TYPED CONTRACT for a Factory WorkItem (the KB's live-work layer).
 *
 * Sibling of knowledge.ts (the Library/Entry contract). Same philosophy:
 *   • Make illegal states unrepresentable — branded ids, enum stages, a
 *     discriminated event union. The compiler owns a WorkItem's shape.
 *   • Determinism at the core — stage transitions, links, and timestamps are
 *     code. Unlike an Entry, a WorkItem needs NO LLM to exist; it is
 *     human/agent-authored prose + typed state.
 *   • Event-sourced — a WorkItem's state is a pure `fold` over an append-only
 *     event log (work-events.jsonl, read and written by client/work-store.ts).
 *
 *   events (append-only JSONL)                 foldWork → live state
 *     work.created ─┐
 *     work.staged  ─┼──▶  reduce ───────────▶  Map<WorkId, WorkItem>
 *     work.noted   ─┘
 *
 * Two orthogonal axes:
 *   • work tree  — `partOf` (initiative → feature → task)   [vertical decomposition]
 *   • area       — `area` field (marketing, analysis, …)    [horizontal grouping]
 * Both live inside one `domain` (the hard boundary + the KB propagation unit).
 */
import { ThreadModelRefSchema } from "@wolfpack/protocol";
import { z } from "zod";
import {
  WORK_KINDS,
  DEFAULT_STAGE_PHASES,
  DEFAULT_WORKSPACE_SHAPE,
  isDone,
  isComplete as isCompletePhase,
  isBindableKind,
  roleOfKind,
  followsIntoActive,
  phaseOfStage,
  readyToGraduate as rulesReadyToGraduate,
  startPlan as rulesStartPlan,
  type StartPlan,
  canGraduate as rulesCanGraduate,
  transitionError,
  placementError as rulesPlacementError,
  dependencyError as rulesDependencyError,
  type RuleItem,
  type StagePhases,
  type Phase,
  type TransitionContext,
  type WorkspaceShape,
} from "@wolfpack/work";
import { DomainId, EntryId, IsoDate, Slug } from "./knowledge.js";

/**
 * The stages kb accepts on parse and write today, in pipeline order. The one place kb lists them.
 * Same names as `STAGES` in @wolfpack/work. `archived` is a flag, not a stage (F6-11).
 */
export const KB_STAGES = ["idea", "plan", "feasibility", "approved", "in_build", "blocked", "shipped", "live", "cancelled"] as const;
export const Stage = z.enum(KB_STAGES);
/**
 * Only for reading a ledger written before F6-11: a stage move to this value, or a created stage of it, folds to the archived
 * flag (stage = the last stage before archiving, `shipped` when there was none). `migrateArchivedStages` rewrites such lines away.
 */
const LEGACY_ARCHIVED = z.literal("archived");
export type Stage = z.infer<typeof Stage>;

// ════════════════════════════════════════════════════════════════════════════
// 1 · BRANDED PRIMITIVES
// ════════════════════════════════════════════════════════════════════════════

/** work-<domain>-<7 alphanumerics>. Mirrors EntryId; a plain string can never be
 *  used where a WorkId is required without going through the parser. */
export const WorkId = z
  .string()
  .regex(/^work-[a-z0-9]+-[0-9A-Za-z]{7}$/, "must be work-<domain>-<7id>")
  .brand<"WorkId">();
export type WorkId = z.infer<typeof WorkId>;

/** A wolf identity used as an assignee: owner | <assistant wolf> | <librarian wolf> | <autonomous wolf>.
 *  Lower-kebab-ish; may start with a digit (e.g. "owner"). */
export const WolfId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]*$/, "must be a wolf id (lower-alnum, hyphens)")
  .brand<"WolfId">();
export type WolfId = z.infer<typeof WolfId>;

// ════════════════════════════════════════════════════════════════════════════
// 2 · THE WORKITEM  — projected (materialized) structured state
// ════════════════════════════════════════════════════════════════════════════

/** A stored schedule instant: ISO 8601 with a zone offset (new), or the legacy local "YYYY-MM-DD HH:MM" with no zone (still read until F18). */
export const ScheduledForSchema = z.union([z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/), z.string().datetime({ offset: true })]);

/** The loop block (work-wolfpack-5hjHbRA): the item runs its `## Prompt` on a cron schedule. Absent = not a loop. Cron parseability is checked by the write ops (kb-store). */
export const LoopSchema = z
  .object({
    /** Five-field cron, owner's local time. */
    repeat: z.string().regex(/^\s*\S+(\s+\S+){4}\s*$/, "repeat must be a 5-field cron expression"),
    whenBusy: z.enum(["parallel", "wait"]),
    ifOffline: z.enum(["skip", "retry"]),
    enabled: z.boolean(),
    dropAfterMinutes: z.number().int().positive().optional(),
    lastRun: z
      .object({ at: z.string().datetime({ offset: true }), status: z.enum(["ok", "failed", "skipped"]), summary: z.string().max(140) })
      .strict()
      .nullable(),
    /** The model picked for this loop; absent = the wolf's default (never null). */
    model: ThreadModelRefSchema.optional(),
  })
  .strict();
export type Loop = z.infer<typeof LoopSchema>;

/**
 * The loop block as a `work.loop` event (and a file's `loop:` line) stores it: without `model`. Releases before the pick read it
 * strictly and drop a block with a key they do not know, so the pick is stored apart (`work.loop-model`, `loopModel:`).
 */
const StoredLoopSchema = LoopSchema.omit({ model: true });
export const storedLoop = ({ model: _model, ...loop }: Loop): Omit<Loop, "model"> => loop;

/** The text under the body's `## Prompt` heading (to the next H1/H2), trimmed; "" when absent. Headings inside code fences do not count. */
export function promptSection(body: string): string {
  let fence: string | undefined;
  let inPrompt = false;
  const out: string[] = [];
  for (const line of body.replace(/\r\n?/g, "\n").split("\n")) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (f) {
      if (!fence) fence = f[0]!.repeat(f.length);
      else if (f[0] === fence[0] && f.length >= fence.length) fence = undefined;
    } else if (!fence) {
      if (inPrompt && /^#{1,2}[ \t]/.test(line)) break;
      if (!inPrompt && /^##[ \t]+Prompt[ \t]*$/.test(line)) {
        inPrompt = true;
        continue;
      }
    }
    if (inPrompt) out.push(line);
  }
  return out.join("\n").trim();
}

export const WorkItem = z.object({
  id: WorkId,
  nodeType: z.literal("work"),
  kind: z.enum(WORK_KINDS), // idea | initiative | feature | task | issue | spike
  domain: DomainId, // one of the declared domains …   (hard boundary)
  /** Horizontal grouping within the domain (marketing, analysis…). Inherits from
   *  the partOf parent at creation time; null for light work. Becomes the
   *  entry's `subsystem` facet on graduation. */
  area: Slug.nullable().default(null),
  title: z.string().min(1).max(200),
  /** One-line summary (≤140 chars) for registry/index display. Auto-generated
   *  on graduation if not set. */
  summary: z.string().max(140).nullable().default(null),
  stage: Stage, // event-sourced lifecycle
  assignee: WolfId,
  /** The done-condition. Required for kind:"task" before it may leave `plan`
   *  (enforced in the ops layer, not the schema — see assertAdvanceable). */
  successCriteria: z.string().nullable().default(null),
  partOf: WorkId.nullable().default(null), // the work tree (null = root)
  dependsOn: z.array(WorkId).default([]), // work → work
  blocks: z.array(WorkId).default([]), // work → work
  /** Date it graduated into the KB, or null. Work never stores a KB entry id:
   *  the Factory publishes into the KB but nothing links the two. */
  graduated: IsoDate.nullable().default(null),
  /** Hidden from boards and closed to Record writes. A flag, not a stage; absent = not archived. Graduation sets it. */
  archived: z.boolean().optional(),
  /** Initiative that never completes (e.g. Releases, which gains a new sprint
   *  feature every sprint). Its features graduate as usual, each updating its entry; the
   *  initiative itself is never offered for completion. */
  standing: z.boolean().default(false),
  /** When this task is scheduled to run. ISO-ish "YYYY-MM-DD HH:MM" in local
   *  time (no TZ). Null = unscheduled. Pair with `durationMinutes` to define a
   *  calendar block; without duration the task is a timeline dot. */
  scheduledFor: ScheduledForSchema.nullable().default(null),
  /** Length of the block in minutes. Null when unscheduled; defaults to 60
   *  when `scheduledFor` is set without an explicit duration (enforced in ops). */
  durationMinutes: z.number().int().positive().nullable().default(null),
  /** The same slot as `{at, minutes}` (derived from scheduledFor/durationMinutes; additive, read-only). */
  schedule: z.object({ at: z.string(), minutes: z.number().int().positive().nullable() }).nullable().optional(),
  /** Optional loop block; only the owner writes it (hub-enforced). */
  loop: LoopSchema.optional(),
  created: IsoDate,
  updated: IsoDate,
  /** Date of the last transition into `shipped` (a later move away does not clear it); absent until the item ships. */
  shipped: IsoDate.optional(),
});
export type WorkItem = z.infer<typeof WorkItem>;

/** The freeform plan/notes prose lives in the markdown file body, NOT in the
 *  event-sourced projection above. The storage layer composes the two. */

// ════════════════════════════════════════════════════════════════════════════
// 3 · EVENT UNION  — the source of truth; state is a fold over these
// ════════════════════════════════════════════════════════════════════════════

/** Relations in the ledger. Only depends_on / blocks can be created now;
 *  "references" and "graduated_to" (work → KB entry) are legacy and parse only
 *  so old events still fold. */
export const LinkRel = z.enum(["references", "depends_on", "blocks", "graduated_to"]);
export const WORK_LINK_RELS = ["depends_on", "blocks"] as const;
export type LinkRel = z.infer<typeof LinkRel>;

/** Optional attribution stamped by the hub on its writes: who (actor id), and for token-authenticated writes the token and host. */
const ATTR = {
  by: z.string().max(128).optional(),
  tokenId: z.string().max(128).optional(),
  hostId: z.string().max(64).optional(),
  /** Write id: every event of one write carries the same one; the item revision counts distinct write ids (see `countWorkRevisions`). Absent on lines written before F7-4: each counts as its own write. */ w: z
    .string()
    .max(40)
    .optional(),
};

export const WorkEvent = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("work.created"),
    id: WorkId,
    at: z.string(),
    ...ATTR,
    kind: z.enum(WORK_KINDS),
    domain: DomainId,
    title: z.string().min(1).max(200),
    assignee: WolfId,
    area: Slug.nullable().default(null),
    partOf: WorkId.nullable().default(null),
    successCriteria: z.string().nullable().default(null),
    stage: z.union([Stage, LEGACY_ARCHIVED]).default(stageNameOfPhase("open", undefined, DEFAULT_WORKSPACE_SHAPE, "last") as Stage),
    /** Legacy: the per-domain Inbox container. The fold drops such an item and re-parents its children to the top level (F7-4). */
    container: z.boolean().optional(),
  }),
  /** The item graduated into the KB (publishes; links nothing). */
  z.object({ type: z.literal("work.graduated"), id: WorkId, at: z.string(), ...ATTR }),
  /** Re-parent an item (validated against the hierarchy by moveWork). */
  z.object({ type: z.literal("work.moved"), id: WorkId, at: z.string(), ...ATTR, partOf: WorkId.nullable() }),
  z.object({ type: z.literal("work.staged"), id: WorkId, at: z.string(), ...ATTR, to: z.union([Stage, LEGACY_ARCHIVED]) }),
  /** The item was archived (hidden, Record closed). A flag: the stage stays where it was. Graduation writes it. */
  z.object({ type: z.literal("work.archived"), id: WorkId, at: z.string(), ...ATTR }),
  z.object({ type: z.literal("work.assigned"), id: WorkId, at: z.string(), ...ATTR, assignee: WolfId }),
  z.object({
    type: z.literal("work.criteria"),
    id: WorkId,
    at: z.string(),
    ...ATTR,
    successCriteria: z.string().nullable(),
  }),
  z.object({ type: z.literal("work.area"), id: WorkId, at: z.string(), ...ATTR, area: Slug.nullable() }),
  z.object({ type: z.literal("work.retitled"), id: WorkId, at: z.string(), ...ATTR, title: z.string().min(1).max(200) }),
  z.object({ type: z.literal("work.deleted"), id: WorkId, at: z.string(), ...ATTR }),
  /** Legacy (F7-4): the fold ignores it; `compactWorkLedger` rewrites it as a Record line. Never written any more. */
  z.object({ type: z.literal("work.noted"), id: WorkId, at: z.string(), ...ATTR, text: z.string().min(1) }),
  z.object({ type: z.literal("work.linked"), id: WorkId, at: z.string(), ...ATTR, rel: LinkRel, target: z.string() }),
  /** Remove a link added by work.linked. */
  z.object({ type: z.literal("work.unlinked"), id: WorkId, at: z.string(), ...ATTR, rel: LinkRel, target: z.string() }),
  /** Legacy (F7-4): ignored by the fold and dropped by compaction. The holder is gone. */
  z.object({ type: z.literal("work.bound"), id: WorkId, at: z.string(), ...ATTR, wolf: WolfId }),
  z.object({ type: z.literal("work.unbound"), id: WorkId, at: z.string(), ...ATTR, wolf: WolfId }),
  /** A content write (Record lines, body, a section): the content lives in the .md, this line is its ledger trace so the revision counts it. The fold ignores it (F7-4, decision 0065). */
  z.object({ type: z.literal("work.content"), id: WorkId, at: z.string(), ...ATTR, what: z.enum(["record", "body", "section"]) }),
  /** Summary generated (typically on completion or graduation) */
  z.object({ type: z.literal("work.summarized"), id: WorkId, at: z.string(), ...ATTR, summary: z.string().max(140) }),
  /** Pin the task to a calendar slot. Both fields nullable so a single event
   *  can set, update, or clear (unschedule) by sending nulls. */
  z.object({
    type: z.literal("work.scheduled"),
    id: WorkId,
    at: z.string(),
    ...ATTR,
    scheduledFor: ScheduledForSchema.nullable(),
    durationMinutes: z.number().int().positive().nullable(),
  }),
  /** Set (a block) or remove (null) the loop block. The hub's scheduler writes lastRun/scheduledFor through the same event. */
  z.object({ type: z.literal("work.loop"), id: WorkId, at: z.string(), ...ATTR, loop: StoredLoopSchema.nullable() }),
  /** The loop's picked model, or null to clear it. Its own type so that an older release skips it and keeps the rest of the loop. */
  z.object({ type: z.literal("work.loop-model"), id: WorkId, at: z.string(), ...ATTR, model: ThreadModelRefSchema.nullable() }),
  /** Mark or unmark an initiative as standing (never completes). */
  z.object({ type: z.literal("work.standing"), id: WorkId, at: z.string(), ...ATTR, standing: z.boolean() }),
]);
export type WorkEvent = z.infer<typeof WorkEvent>;

/** Parse one raw ledger line into a WorkEvent, or null to skip (forward-compat).
 *  Used by readWorkLedger. */
export function parseWorkEvent(raw: unknown): WorkEvent | null {
  const r = WorkEvent.safeParse(raw);
  return r.success ? r.data : null;
}

// ════════════════════════════════════════════════════════════════════════════
// 4 · THE FOLD  — pure projection: events → live WorkItems
// ════════════════════════════════════════════════════════════════════════════

/** Date (YYYY-MM-DD) from an event timestamp ("YYYY-MM-DD HH:MM"). */
const dateOf = (at: string): IsoDate => IsoDate.parse(at.slice(0, 10));

const pushUnique = <T>(arr: readonly T[], v: T): T[] => [...new Set([...arr, v])];

/** The legacy inbox ids each fold result dropped, for an incremental fold seeded with it. */
const legacyOfFold = new WeakMap<object, ReadonlySet<WorkId>>();

/**
 * Fold a full event sequence into the current state of every WorkItem it
 * describes. Pure: same events → same map. Events for an unknown id (no prior
 * work.created) are skipped, so a truncated/foreign log never throws.
 */
export function foldWork(events: WorkEvent[], seed?: ReadonlyMap<WorkId, WorkItem>): Map<WorkId, WorkItem> {
  // `seed` is the fold of the events before `events` (an incremental fold): items are replaced, never mutated, so it is shared, not copied deeply.
  const items = new Map<WorkId, WorkItem>(seed);
  // Legacy inbox ids seen so far: carried from the seed's fold, so a child created later under an inbox the seed dropped is still re-parented.
  const legacyInboxes = new Set<WorkId>(seed ? legacyOfFold.get(seed) : undefined);

  for (const e of events) {
    if (e.type === "work.created") {
      if (e.container) {
        legacyInboxes.add(e.id);
        continue;
      } // the old Inbox container no longer exists
      items.set(
        e.id,
        WorkItem.parse({
          id: e.id,
          nodeType: "work",
          kind: e.kind,
          domain: e.domain,
          area: e.area ?? null,
          title: e.title,
          summary: null,
          stage: e.stage === "archived" ? doneStageName() : (e.stage ?? stageNameOfPhase("open", e.kind, KB_WORKSPACE, "last")),
          ...(e.stage === "archived" ? { archived: true } : {}),
          assignee: e.assignee,
          successCriteria: e.successCriteria ?? null,
          partOf: e.partOf ?? null,
          dependsOn: [],
          blocks: [],
          graduated: null,
          created: dateOf(e.at),
          updated: dateOf(e.at),
          ...(e.stage === doneStageName() ? { shipped: dateOf(e.at) } : {}),
        }),
      );
      continue;
    }

    if (e.type === "work.noted" || e.type === "work.bound" || e.type === "work.unbound" || e.type === "work.content") continue; // legacy lines, and the content trace: no fold effect
    const cur = items.get(e.id);
    if (!cur) continue; // event for an unknown item — skip

    const next: WorkItem = { ...cur, updated: dateOf(e.at) };
    switch (e.type) {
      case "work.archived":
        next.archived = true;
        break;
      case "work.staged":
        if (e.to === "archived") {
          next.archived = true; // legacy line: the flag; the stage stays the last one before archiving
          break;
        }
        next.stage = e.to;
        if (e.to === doneStageName()) next.shipped = dateOf(e.at);
        break;
      case "work.assigned":
        next.assignee = e.assignee;
        break;
      case "work.criteria":
        next.successCriteria = e.successCriteria;
        break;
      case "work.area":
        next.area = e.area;
        break;
      case "work.retitled":
        next.title = e.title;
        break;
      case "work.deleted":
        items.delete(e.id);
        continue;
      case "work.linked":
        switch (e.rel) {
          case "references":
            break; // legacy work → KB link: dropped
          case "graduated_to":
            next.graduated ??= dateOf(e.at); // legacy: now just the graduation date
            break;
          case "depends_on":
            next.dependsOn = pushUnique(cur.dependsOn, WorkId.parse(e.target));
            break;
          case "blocks":
            next.blocks = pushUnique(cur.blocks, WorkId.parse(e.target));
            break;
        }
        break;
      case "work.summarized":
        next.summary = e.summary;
        break;
      case "work.scheduled":
        next.scheduledFor = e.scheduledFor;
        next.durationMinutes = e.durationMinutes;
        next.schedule = e.scheduledFor === null ? null : { at: e.scheduledFor, minutes: e.durationMinutes };
        break;
      case "work.loop":
        if (e.loop === null) delete next.loop;
        else next.loop = cur.loop?.model ? { ...e.loop, model: cur.loop.model } : e.loop;
        break;
      case "work.loop-model":
        if (cur.loop) next.loop = e.model ? { ...cur.loop, model: e.model } : storedLoop(cur.loop);
        break;
      case "work.standing":
        next.standing = e.standing;
        break;
      case "work.moved":
        next.partOf = e.partOf;
        break;
      case "work.graduated":
        next.graduated = dateOf(e.at);
        break;
      case "work.unlinked": {
        const drop = <T>(arr: readonly T[]) => arr.filter((x) => (x as unknown as string) !== e.target);
        if (e.rel === "depends_on") next.dependsOn = drop(cur.dependsOn);
        if (e.rel === "blocks") next.blocks = drop(cur.blocks);
        break;
      }
    }
    items.set(e.id, next);
  }

  if (legacyInboxes.size > 0) {
    for (const [id, it] of items) if (it.partOf && legacyInboxes.has(it.partOf)) items.set(id, { ...it, partOf: null });
    legacyOfFold.set(items, legacyInboxes);
  }
  return items;
}

/** Project a single WorkItem from a full event sequence (null if never created). */
export function projectWork(events: WorkEvent[], id: WorkId): WorkItem | null {
  return foldWork(events).get(id) ?? null;
}

// ════════════════════════════════════════════════════════════════════════════
// 5 · RULES  — enforced in the ops layer, kept pure here
// ════════════════════════════════════════════════════════════════════════════

/** Stage order for linear advancement (dev path). Personal/light items simply
 *  use a subset; the machine is a superset. */
export const STAGE_ORDER = KB_STAGES;

/** The shape kb enforces until the hub serves each workspace's own (F7): the default shape. */
export const KB_WORKSPACE: WorkspaceShape = DEFAULT_WORKSPACE_SHAPE;

/** The stage → phase map of the shape kb enforces. */
export const STAGE_PHASES: StagePhases = DEFAULT_STAGE_PHASES;

/** Shipped or live: the stage's phase is `done` (cancelled is closed, not done). */
export const isDoneStage = (stage: string): boolean => isDone(stage, STAGE_PHASES);

/** No more work: the stage's phase is `done` or `closed` (shipped, live, cancelled). */
export const isCompleteStage = (stage: string): boolean => isCompletePhase(stage, STAGE_PHASES);

/** True once a work item has shipped (or gone further). */
export function isComplete(item: Pick<WorkItem, "stage">): boolean {
  return isCompleteStage(item.stage);
}

/** Hidden from boards: the archived flag. Not the same as complete. */
export function isHidden(item: Pick<WorkItem, "archived">): boolean {
  return item.archived === true;
}

/**
 * Guard a stage transition against the workspace's table (packages/work rules): a stage outside the table or the kind's
 * stages, a needsCriteria kind entering the ready phase or later without criteria, a container entering a complete stage, and
 * leaving waiting for anything but the stage it came from, by the owner or the assignee. Returns an error string, or null.
 */
export function assertAdvanceable(item: WorkItem, to: string, shape: WorkspaceShape = KB_WORKSPACE, ctx: TransitionContext = {}): string | null {
  return transitionError(shape, item as unknown as RuleItem, to, ctx)?.message ?? null;
}

// ════════════════════════════════════════════════════════════════════════════
// 6 · HIERARCHY  — what may contain what, and what an agent may bind to
// ════════════════════════════════════════════════════════════════════════════
//
// Which kind may sit under which is the workspace shape's `parents` data; the roles are fixed:
//   container   → holds deliverables (and loose units)
//   deliverable → holds units (and, up to the depth limit, deliverables)
//   unit        → bindable work
//   note        → standalone, not bindable

/** Kinds an agent session can bind to: the unit role of the workspace. */
export function isBindable(item: Pick<WorkItem, "kind">, shape: WorkspaceShape = KB_WORKSPACE): boolean {
  return isBindableKind(shape, item.kind);
}

type ParentLike = Pick<WorkItem, "id" | "kind" | "domain" | "title"> & { container?: boolean } & { partOf?: WorkItem["partOf"] };

/**
 * Why `kind` may not sit under `parent` (null = no parent), or null if it may.
 * Pure: the ops layer enforces it on create and move. `lookup` resolves ancestors for the deliverable depth limit.
 */
export function placementError(
  child: Pick<WorkItem, "kind" | "domain"> & { container?: boolean },
  parent: ParentLike | null,
  shape: WorkspaceShape = KB_WORKSPACE,
  lookup?: (id: string) => ParentLike | undefined,
): string | null {
  return rulesPlacementError(shape, child, parent as never, lookup as never, child.domain as string);
}

// ════════════════════════════════════════════════════════════════════════════
// 7 · DEPENDENCIES  — same nearest deliverable (or container), acyclic
// ════════════════════════════════════════════════════════════════════════════

type DepNode = Pick<WorkItem, "id" | "kind" | "partOf" | "title" | "dependsOn">;

/** Why `item` may not depend on `target`, or null if it may. */
export function dependencyError(item: DepNode, target: DepNode, all: DepNode[], shape: WorkspaceShape = KB_WORKSPACE): string | null {
  return rulesDependencyError(shape, item as never, target as never, all as never);
}

// ════════════════════════════════════════════════════════════════════════════
// 8 · ROLES AND PHASES  — what callers outside kb read (never kind or stage names)
// ════════════════════════════════════════════════════════════════════════════

/** The role of a kind in the workspace: container, deliverable, unit or note. */
export const roleOfWorkKind = (kind: string, shape: WorkspaceShape = KB_WORKSPACE) => roleOfKind(shape, kind);

/** The kind names that hold a role in the workspace, in shape order. */
export const kindsOfRole = (role: "container" | "deliverable" | "unit" | "note", shape: WorkspaceShape = KB_WORKSPACE): string[] =>
  shape.kinds.filter((k) => k.role === role).map((k) => k.name);

/** The first kind with the role (what code creates when it needs one, e.g. the Inbox is a deliverable). Throws when the shape has none. */
export function kindOfRole(role: "container" | "deliverable" | "unit" | "note", shape: WorkspaceShape = KB_WORKSPACE): string {
  const k = kindsOfRole(role, shape)[0];
  if (!k) throw new Error(`the workspace has no ${role} kind`);
  return k;
}

/** The first stage of the active phase (where started work sits). Throws when the shape has none. */
export function activeStageName(shape: WorkspaceShape = KB_WORKSPACE): string {
  const s = shape.stages.find((x) => x.phase === "active");
  if (!s) throw new Error("the workspace has no active stage");
  return s.name;
}

/** The first stage of the done phase (what shipping moves an item to). Throws when the shape has none. */
export function doneStageName(shape: WorkspaceShape = KB_WORKSPACE): string {
  const s = shape.stages.find((x) => x.phase === "done");
  if (!s) throw new Error("the workspace has no done stage");
  return s.name;
}

/** The phase of a stage in the workspace (undefined for an unknown stage). */
export const phaseOfWorkStage = (stage: string, shape: WorkspaceShape = KB_WORKSPACE): Phase | undefined => phaseOfStage(shape, stage);

/** The stage a kind enters first for a phase: the first stage of that phase the kind allows (its own subset when it has one). Throws when none. */
export function stageNameOfPhase(phase: Phase, kind: string | undefined, shape: WorkspaceShape = KB_WORKSPACE, which: "first" | "last" = "first"): string {
  const allowed = kind ? shape.kinds.find((k) => k.name === kind)?.stages : undefined;
  const pick = (xs: readonly { name: string; phase: Phase }[]) => {
    const inPhase = xs.filter((x) => x.phase === phase);
    return which === "first" ? inPhase[0] : inPhase[inPhase.length - 1];
  };
  const s = pick(shape.stages.filter((x) => !allowed || allowed.includes(x.name))) ?? pick(shape.stages);
  if (!s) throw new Error(`the workspace has no ${phase} stage`);
  return s.name;
}

/** The active-phase stage an ancestor moves to when work below it starts, or null when it is not before that phase. */
export const followsIntoActiveStage = (
  item: Pick<WorkItem, "id" | "kind" | "stage"> & { container?: boolean },
  shape: WorkspaceShape = KB_WORKSPACE,
): string | null => followsIntoActive(shape, item as unknown as RuleItem);

/** Ready to graduate (never automatic): the ship and graduation rules of @wolfpack/work. */
export const isReadyToGraduate = (item: WorkItem | undefined, all: readonly WorkItem[], shape: WorkspaceShape = KB_WORKSPACE): boolean =>
  rulesReadyToGraduate(shape, item as unknown as RuleItem | undefined, all as unknown as RuleItem[]);

/** Whether the item could ever graduate: not a note or container, complete, not graduated yet. */
export const isGraduatable = (item: WorkItem, shape: WorkspaceShape = KB_WORKSPACE): boolean => rulesCanGraduate(shape, item as unknown as RuleItem);

/** Starting an item (claim): placement, phase, transition and the reassign gate, with no hold on the item (see startPlan in @wolfpack/work). */
export const planStart = (
  item: WorkItem,
  parent: WorkItem | null,
  wolf: string,
  lookup?: (id: string) => WorkItem | undefined,
  shape: WorkspaceShape = KB_WORKSPACE,
): StartPlan => rulesStartPlan(shape, item as unknown as RuleItem, parent as unknown as RuleItem | null, wolf, lookup as never);
