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
import { z } from "zod";
import { WORK_KINDS, LEGACY_STAGE_PHASES, isDone, isComplete as isCompletePhase, type StagePhases } from "@wolfpack/work";
import { DomainId, EntryId, IsoDate, Slug } from "./knowledge.js";

/**
 * The stages kb accepts on parse and write today, in pipeline order. The one place kb lists them.
 * Same names as `LEGACY_STAGE_PHASES` in @wolfpack/work minus `blocked` and `cancelled`, which F6's
 * per-workspace validation opens. `archived` stays until F6 migrates it to the flag.
 */
export const KB_STAGES = ["idea", "plan", "feasibility", "approved", "in_build", "shipped", "live", "archived"] as const;
export const Stage = z.enum(KB_STAGES);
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

/** One activity-log entry (appended by work.noted events). */
export const WorkLogEntry = z.object({
  at: z.string(), // "YYYY-MM-DD HH:MM"
  text: z.string().min(1),
});
export type WorkLogEntry = z.infer<typeof WorkLogEntry>;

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
  /** Hidden from boards. A flag, not a stage; absent = not archived. The legacy
   *  `archived` stage still parses until F6 migrates stored data. */
  archived: z.boolean().optional(),
  /** A holding container (the per-domain Inbox): never ships or graduates. */
  container: z.boolean().default(false),
  /** Initiative that never completes (e.g. Releases, which gains a new sprint
   *  feature every sprint). Its features graduate as usual, each updating its entry; the
   *  initiative itself is never offered for completion. */
  standing: z.boolean().default(false),
  /** When this task is scheduled to run. ISO-ish "YYYY-MM-DD HH:MM" in local
   *  time (no TZ). Null = unscheduled. Pair with `durationMinutes` to define a
   *  calendar block; without duration the task is a timeline dot. */
  scheduledFor: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/).nullable().default(null),
  /** Length of the block in minutes. Null when unscheduled; defaults to 60
   *  when `scheduledFor` is set without an explicit duration (enforced in ops). */
  durationMinutes: z.number().int().positive().nullable().default(null),
  /** The wolf holding this item (folded from work.bound / work.unbound); absent until first bound. Additive; not rendered to the .md. */
  boundBy: WolfId.nullable().optional(),
  log: z.array(WorkLogEntry).default([]),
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
const ATTR = { by: z.string().max(128).optional(), tokenId: z.string().max(128).optional(), hostId: z.string().max(64).optional() };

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
    stage: Stage.default("plan"),
    container: z.boolean().default(false),
  }),
  /** The item graduated into the KB (publishes; links nothing). */
  z.object({ type: z.literal("work.graduated"), id: WorkId, at: z.string(), ...ATTR }),
  /** Re-parent an item (validated against the hierarchy by moveWork). */
  z.object({ type: z.literal("work.moved"), id: WorkId, at: z.string(), ...ATTR, partOf: WorkId.nullable() }),
  z.object({ type: z.literal("work.staged"), id: WorkId, at: z.string(), ...ATTR, to: Stage }),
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
  z.object({ type: z.literal("work.noted"), id: WorkId, at: z.string(), ...ATTR, text: z.string().min(1) }),
  z.object({ type: z.literal("work.linked"), id: WorkId, at: z.string(), ...ATTR, rel: LinkRel, target: z.string() }),
  /** Remove a link added by work.linked. */
  z.object({ type: z.literal("work.unlinked"), id: WorkId, at: z.string(), ...ATTR, rel: LinkRel, target: z.string() }),
  /** Wolf binds to this work item (starts active work session) */
  z.object({ type: z.literal("work.bound"), id: WorkId, at: z.string(), ...ATTR, wolf: WolfId }),
  /** Wolf unbinds from this work item (ends active work session) */
  z.object({ type: z.literal("work.unbound"), id: WorkId, at: z.string(), ...ATTR, wolf: WolfId }),
  /** Summary generated (typically on completion or graduation) */
  z.object({ type: z.literal("work.summarized"), id: WorkId, at: z.string(), ...ATTR, summary: z.string().max(140) }),
  /** Pin the task to a calendar slot. Both fields nullable so a single event
   *  can set, update, or clear (unschedule) by sending nulls. */
  z.object({
    type: z.literal("work.scheduled"),
    id: WorkId,
    at: z.string(),
    ...ATTR,
    scheduledFor: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/).nullable(),
    durationMinutes: z.number().int().positive().nullable(),
  }),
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

/**
 * Fold a full event sequence into the current state of every WorkItem it
 * describes. Pure: same events → same map. Events for an unknown id (no prior
 * work.created) are skipped, so a truncated/foreign log never throws.
 */
export function foldWork(events: WorkEvent[]): Map<WorkId, WorkItem> {
  const items = new Map<WorkId, WorkItem>();

  for (const e of events) {
    if (e.type === "work.created") {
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
          stage: e.stage ?? "plan",
          assignee: e.assignee,
          successCriteria: e.successCriteria ?? null,
          partOf: e.partOf ?? null,
          dependsOn: [],
          blocks: [],
          graduated: null,
          container: e.container ?? false,
          log: [],
          created: dateOf(e.at),
          updated: dateOf(e.at),
          ...(e.stage === "shipped" ? { shipped: dateOf(e.at) } : {}),
        })
      );
      continue;
    }

    const cur = items.get(e.id);
    if (!cur) continue; // event for an unknown item — skip

    const next: WorkItem = { ...cur, updated: dateOf(e.at) };
    switch (e.type) {
      case "work.staged":
        next.stage = e.to;
        if (e.to === "shipped") next.shipped = dateOf(e.at);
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
      case "work.noted":
        next.log = [...cur.log, { at: e.at, text: e.text }];
        break;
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
      case "work.bound":
        // Also informational for work memory; additionally records the holder (hub claim). LAST WRITER WINS, no origin filter:
        // a legacy bound with no matching unbound reads as held; an operator clears it with a hub unclaim. A bind from outside
        // the hub can displace a hub claim until wolves are repointed (JPhfaEL / cutover).
        next.boundBy = e.wolf;
        break;
      case "work.unbound":
        // Only the current holder's unbind releases (a stale unbind from a former holder is ignored).
        if (cur.boundBy === e.wolf) next.boundBy = null;
        break;
      case "work.summarized":
        next.summary = e.summary;
        break;
      case "work.scheduled":
        next.scheduledFor = e.scheduledFor;
        next.durationMinutes = e.durationMinutes;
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

/** The live stage → phase map. Stored data still carries the legacy `archived` stage until F6 migrates it to a flag. */
export const STAGE_PHASES: StagePhases = LEGACY_STAGE_PHASES;

/** Shipped or live: the stage's phase is `done` (archived and cancelled are closed, not done). */
export const isDoneStage = (stage: string): boolean => isDone(stage, STAGE_PHASES);

/** No more work: the stage's phase is `done` or `closed` (shipped, live, cancelled, legacy archived). */
export const isCompleteStage = (stage: string): boolean => isCompletePhase(stage, STAGE_PHASES);

/** True once a work item has shipped (or gone further). */
export function isComplete(item: Pick<WorkItem, "stage">): boolean {
  return isCompleteStage(item.stage);
}

/** Hidden from boards: the archived flag, or the legacy `archived` stage. Not the same as complete. */
export function isHidden(item: Pick<WorkItem, "stage" | "archived">): boolean {
  return item.archived === true || item.stage === "archived";
}

/**
 * Guard a stage transition. A `task` may not advance past `plan` without a
 * success criterion — every job must declare its done-condition. Returns an
 * error string, or null when the transition is allowed.
 */
export function assertAdvanceable(item: WorkItem, to: Stage): string | null {
  if (item.container && isCompleteStage(to)) {
    return `${item.title} is a holding container and never ships`;
  }
  const past = (s: Stage) => STAGE_ORDER.indexOf(to) > STAGE_ORDER.indexOf(s);
  if (item.kind === "task" && past("plan") && !item.successCriteria?.trim()) {
    return `task ${item.id} needs a success_criteria before advancing past "plan"`;
  }
  return null;
}

// ════════════════════════════════════════════════════════════════════════════
// 6 · HIERARCHY  — what may contain what, and what an agent may bind to
// ════════════════════════════════════════════════════════════════════════════
//
//   initiative            → contains only features         (parent: none)
//   feature               → contains task / issue / spike   (parent: initiative or none)
//   task · issue · spike  → bindable work units             (parent: a feature)
//   idea                  → standalone, not bindable

/** Kinds an agent session can bind to. Features and initiatives are workspaces. */
export const BINDABLE_KINDS: readonly WorkItem["kind"][] = ["task", "issue", "spike"];

export function isBindable(item: Pick<WorkItem, "kind">): boolean {
  return BINDABLE_KINDS.includes(item.kind);
}

/** Title of the per-domain holding container for strays. */
export const INBOX_TITLE = "Inbox";

type ParentLike = Pick<WorkItem, "id" | "kind" | "domain" | "title" | "container">;

/** "a task", "an initiative". */
const an = (word: string) => (/^[aeiou]/.test(word) ? `an ${word}` : `a ${word}`);

/**
 * Why `kind` may not sit under `parent` (null = no parent), or null if it may.
 * Pure: the ops layer enforces it on create and move.
 */
export function placementError(
  child: Pick<WorkItem, "kind" | "domain"> & { container?: boolean },
  parent: ParentLike | null
): string | null {
  if (parent && parent.domain !== child.domain) {
    return `${parent.title} is in domain ${parent.domain}, not ${child.domain}`;
  }
  switch (child.kind) {
    case "initiative":
    case "idea":
      return parent ? `${an(child.kind)} cannot have a parent` : null;
    case "feature":
      if (child.container && parent) return "the Inbox cannot have a parent";
      if (!parent || parent.kind === "initiative") return null;
      return `a feature can only sit under an initiative (not ${an(parent.kind)})`;
    case "task":
    case "issue":
    case "spike":
      if (!parent) return `${an(child.kind)} needs a feature (or the Inbox) as its parent`;
      if (parent.kind === "feature") return null;
      return `${an(child.kind)} can only sit under a feature (not ${an(parent.kind)})`;
  }
}

// ════════════════════════════════════════════════════════════════════════════
// 7 · DEPENDENCIES  — same-scope only, acyclic
// ════════════════════════════════════════════════════════════════════════════
//
//   task · issue · spike → a work unit in the SAME feature
//   feature              → a feature under the SAME initiative (standalone: none)
//   initiative · idea    → none          never across initiatives, never cyclic

type DepNode = Pick<WorkItem, "id" | "kind" | "partOf" | "title" | "dependsOn">;

/** Why `item` may not depend on `target`, or null if it may. */
export function dependencyError(item: DepNode, target: DepNode, all: DepNode[]): string | null {
  if (item.id === target.id) return "an item cannot depend on itself";
  if (isBindable(item)) {
    if (!isBindable(target)) return `a ${item.kind} can only depend on a task, issue or spike`;
    if (!item.partOf || item.partOf !== target.partOf) return "tasks can only depend on tasks in the same feature";
  } else if (item.kind === "feature") {
    if (target.kind !== "feature") return "a feature can only depend on another feature";
    if (!item.partOf || item.partOf !== target.partOf) return "features can only depend on features under the same initiative";
  } else {
    return `${an(item.kind)} cannot have dependencies`;
  }
  // Cycle: does target already (transitively) depend on item?
  const byId = new Map(all.map((n) => [n.id as string, n]));
  const seen = new Set<string>();
  const stack = [target.id as string];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === item.id) return `"${target.title}" already depends on "${item.title}" (that would be a cycle)`;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const d of byId.get(cur)?.dependsOn ?? []) stack.push(d as string);
  }
  return null;
}
