/**
 * Work rules driven by a workspace shape (design 05 §2-§4): stage transitions, placement, dependencies, ship roll-up and
 * graduation readiness. Pure. Every predicate reads a kind's role and a stage's phase from the shape; no kind or stage name
 * is written in this file. Names only ever come from the shape (data), for example in messages.
 */
import { isComplete as phaseIsComplete, type Phase, type Role, type StagePhases } from "./phase.js";
import type { KindDef, WorkspaceShape } from "./shape.js";

/** The slice of a work item the rules read. */
export interface RuleItem {
  id: string;
  kind: string;
  stage: string;
  partOf?: string | null;
  title?: string;
  assignee?: string | null;
  successCriteria?: string | null;
  /** Holding container (the Inbox): a deliverable-kind item that is a container until F7 re-parents its children. */
  container?: boolean;
  standing?: boolean;
  /** Set once graduated (a value or a flag). */
  graduated?: unknown;
  archived?: boolean;
  dependsOn?: readonly string[];
}

export type RuleCode =
  | "unknown_stage"
  | "stage_not_allowed"
  | "container_complete"
  | "needs_criteria"
  | "waiting_exit"
  | "waiting_exit_actor";

export interface RuleRefusal {
  code: RuleCode;
  message: string;
}

// ── lookups ─────────────────────────────────────────────────────────────────

export const kindDef = (shape: WorkspaceShape, kind: string): KindDef | undefined => shape.kinds.find((k) => k.name === kind);
export const roleOfKind = (shape: WorkspaceShape, kind: string): Role | undefined => kindDef(shape, kind)?.role;
export const phaseOfStage = (shape: WorkspaceShape, stage: string): Phase | undefined => shape.stages.find((s) => s.name === stage)?.phase;
export const stagePhases = (shape: WorkspaceShape): StagePhases => Object.fromEntries(shape.stages.map((s) => [s.name, s.phase]));

/** The first stage (pipeline order) in a phase: where code moves an item when it must enter that phase. */
export const stageOfPhase = (shape: WorkspaceShape, phase: Phase): string | undefined => shape.stages.find((s) => s.phase === phase)?.name;

/** Bindable kinds: the unit role. */
export const isBindableKind = (shape: WorkspaceShape, kind: string): boolean => roleOfKind(shape, kind) === "unit";
export const isBindable = (shape: WorkspaceShape, item: Pick<RuleItem, "kind">): boolean => isBindableKind(shape, item.kind);

/** Done or closed phase (shipped, live, cancelled…): the set that gates roll-up, graduation and "a container cannot complete". */
export const isCompleteIn = (shape: WorkspaceShape, stage: string): boolean => phaseIsComplete(stage, stagePhases(shape));

/** A child needs no more work: its stage is complete, or it was archived (a flag; archiving closes the item whatever stage it was in). */
const childComplete = (shape: WorkspaceShape, k: RuleItem): boolean => k.archived === true || isCompleteIn(shape, k.stage);

const kindNamesOf = (shape: WorkspaceShape, role: Role): string[] => shape.kinds.filter((k) => k.role === role).map((k) => k.name);
const an = (word: string) => (/^[aeiou]/.test(word) ? `an ${word}` : `a ${word}`);
const orList = (words: string[]) => (words.length <= 1 ? words.join("") : `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`);

// ── stage transitions (F6-8) ────────────────────────────────────────────────

export interface TransitionContext {
  /** The stage the item was in before it entered waiting (from the event log). Unknown = any non-waiting exit is allowed. */
  priorStage?: string;
  /** Who moves it. Absent = a system caller (no actor check). */
  actor?: { id: string; owner: boolean };
}

const PHASES_NEEDING_CRITERIA: readonly Phase[] = ["ready", "active", "waiting", "done"];

/**
 * Why `item` may not move to stage `to`, or null. Outside the workspace's table (an unknown stage, or one the kind does not
 * allow) is refused; a needsCriteria kind needs criteria to enter the ready phase or later; a container never enters a complete
 * stage; waiting exits only to the stage it came from, by the owner or the assignee.
 */
export function transitionError(shape: WorkspaceShape, item: RuleItem, to: string, ctx: TransitionContext = {}): RuleRefusal | null {
  const toPhase = phaseOfStage(shape, to);
  if (!toPhase) return { code: "unknown_stage", message: `"${to}" is not a stage of this workspace` };
  const def = kindDef(shape, item.kind);
  if (def?.stages && !def.stages.includes(to)) {
    return { code: "stage_not_allowed", message: `${an(item.kind)} cannot be in stage "${to}" (allowed: ${def.stages.join(", ")})` };
  }
  if ((item.container || def?.role === "container") && (toPhase === "done" || toPhase === "closed")) {
    return { code: "container_complete", message: `${item.title ?? item.id} is a holding container and never ships` };
  }
  if (def?.needsCriteria && PHASES_NEEDING_CRITERIA.includes(toPhase) && !item.successCriteria?.trim()) {
    const lastOpen = [...shape.stages].reverse().find((s) => s.phase === "open")?.name ?? "the open phase";
    return { code: "needs_criteria", message: `${item.kind} ${item.id} needs a success_criteria before advancing past "${lastOpen}"` };
  }
  if (phaseOfStage(shape, item.stage) === "waiting" && toPhase !== "waiting") {
    if (ctx.priorStage !== undefined && to !== ctx.priorStage) {
      return { code: "waiting_exit", message: `${item.id} is waiting; it can only go back to "${ctx.priorStage}"` };
    }
    if (ctx.actor && !ctx.actor.owner && (!item.assignee || ctx.actor.id !== item.assignee)) {
      return { code: "waiting_exit_actor", message: `only the owner or the assignee can move ${item.id} out of waiting` };
    }
  }
  return null;
}

// ── placement (F6-9) ────────────────────────────────────────────────────────

type Lookup = (id: string) => RuleItem | undefined;

function deliverableDepth(shape: WorkspaceShape, from: RuleItem | null, lookup: Lookup | undefined): number {
  let depth = 0;
  const seen = new Set<string>();
  for (let cur = from; cur && !seen.has(cur.id); cur = cur.partOf && lookup ? lookup(cur.partOf) ?? null : null) {
    seen.add(cur.id);
    if (roleOfKind(shape, cur.kind) === "deliverable") depth++;
  }
  return depth;
}

/** Why `child` may not sit under `parent` (null = no parent), or null if it may. A unit may have no parent: the Inbox is the items with a null parent (F7-4). */
export function placementError(
  shape: WorkspaceShape,
  child: Pick<RuleItem, "kind"> & { container?: boolean },
  parent: (Pick<RuleItem, "id" | "kind" | "title"> & { domain?: string; partOf?: string | null }) | null,
  lookup?: Lookup,
  childDomain?: string,
): string | null {
  if (parent && childDomain !== undefined && parent.domain !== undefined && parent.domain !== childDomain) {
    return `${parent.title} is in domain ${parent.domain}, not ${childDomain}`;
  }
  const def = kindDef(shape, child.kind);
  if (!def) return `"${child.kind}" is not a kind of this workspace`;
  if (child.container && parent) return "the Inbox cannot have a parent";
  const allowed = def.parents.filter((p) => p !== "none");
  if (!parent) return null; // a unit with no parent is in the Inbox: the null-parent, non-container items (F7-4)
  if (allowed.length === 0) return `${an(child.kind)} cannot have a parent`;
  if (!allowed.includes(parent.kind)) {
    return `${an(child.kind)} can only sit under ${orList(allowed.map(an))} (not ${an(parent.kind)})`;
  }
  if (def.role === "deliverable") {
    const depth = 1 + deliverableDepth(shape, parent as RuleItem, lookup);
    if (depth > shape.placement.maxDeliverableDepth) {
      return `${shape.kinds.find((k) => k.role === "deliverable")?.name ?? "deliverable"}s nest at most ${shape.placement.maxDeliverableDepth} levels`;
    }
  }
  return null;
}

// ── dependencies (F6-9) ─────────────────────────────────────────────────────

/** The nearest ancestor that is a deliverable or a container: the scope two items must share to depend on each other. */
function scopeOf(shape: WorkspaceShape, item: RuleItem, byId: Map<string, RuleItem>): string | null {
  const seen = new Set<string>([item.id]);
  for (let cur = item.partOf ? byId.get(item.partOf) : undefined; cur && !seen.has(cur.id); cur = cur.partOf ? byId.get(cur.partOf) : undefined) {
    seen.add(cur.id);
    const role = roleOfKind(shape, cur.kind);
    if (role === "deliverable" || role === "container") return cur.id;
  }
  return null;
}

/** Why `item` may not depend on `target`, or null. Units depend on units, deliverables on deliverables, within one nearest deliverable (or container); acyclic. */
export function dependencyError(shape: WorkspaceShape, item: RuleItem, target: RuleItem, all: readonly RuleItem[]): string | null {
  if (item.id === target.id) return "an item cannot depend on itself";
  const role = roleOfKind(shape, item.kind);
  const byId = new Map(all.map((n) => [n.id, n]));
  if (role === "unit") {
    if (roleOfKind(shape, target.kind) !== "unit") return `${an(item.kind)} can only depend on ${an(orList(kindNamesOf(shape, "unit"))).replace(/^an? /, "a ")}`;
    const scope = scopeOf(shape, item, byId);
    if (!scope || scope !== scopeOf(shape, target, byId)) {
      return `${item.kind}s can only depend on ${target.kind === item.kind ? item.kind : "work"}s in the same ${kindNamesOf(shape, "deliverable")[0] ?? "deliverable"}`;
    }
  } else if (role === "deliverable") {
    if (roleOfKind(shape, target.kind) !== "deliverable") return `${an(item.kind)} can only depend on another ${item.kind}`;
    const scope = scopeOf(shape, item, byId);
    if (!scope || scope !== scopeOf(shape, target, byId)) {
      return `${item.kind}s can only depend on ${item.kind}s under the same ${kindNamesOf(shape, "container")[0] ?? "container"}`;
    }
  } else {
    return `${an(item.kind)} cannot have dependencies`;
  }
  const seen = new Set<string>();
  const stack = [target.id];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === item.id) return `"${target.title ?? target.id}" already depends on "${item.title ?? item.id}" (that would be a cycle)`;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const d of byId.get(cur)?.dependsOn ?? []) stack.push(d);
  }
  return null;
}

/**
 * The Inbox (signed, F7-10): the items with a null parent that are not containers, in any kind and any stage (a note's `idea` and
 * `cancelled` included). Archived items are hidden from boards, so they are not listed. Not a stored item: it is a view.
 */
export function isInbox(item: Pick<RuleItem, "partOf" | "container" | "archived">): boolean {
  return !item.partOf && !item.container && item.archived !== true;
}

// ── roll-up and graduation (F6-9) ───────────────────────────────────────────

/**
 * Deliverable roll-up (05 §4): it ships when it has at least one child and every child is in the done phase or cancelled;
 * a shipped deliverable whose child is open again goes back to the active phase. Returns the move, or null for no change.
 * Containers, standing, graduated and archived items, and items whose stage the workspace does not know, are left alone.
 * A nested deliverable counts as a child once it has shipped itself, so the roll-up reaches the top across two levels.
 */
export function shipDecision(shape: WorkspaceShape, item: RuleItem, kids: readonly RuleItem[]): { to: string; text: string } | null {
  if (roleOfKind(shape, item.kind) !== "deliverable") return null;
  if (item.container || item.standing || item.graduated || item.archived) return null;
  const phase = phaseOfStage(shape, item.stage);
  if (!phase || phase === "closed" || kids.length === 0) return null;
  const allDone = kids.every((k) => childComplete(shape, k));
  const shipTo = stageOfPhase(shape, "done");
  const buildTo = stageOfPhase(shape, "active");
  if (allDone && phase !== "done" && shipTo) return { to: shipTo, text: "auto: all tasks shipped" };
  if (!allDone && item.stage === shipTo && buildTo) return { to: buildTo, text: "auto: task reopened" };
  return null;
}

/** The active-phase stage an ancestor moves to when work below it starts, or null when it is not before that phase (or is a holding container). */
export function followsIntoActive(shape: WorkspaceShape, ancestor: RuleItem): string | null {
  if (ancestor.container) return null;
  const phase = phaseOfStage(shape, ancestor.stage);
  if (phase !== "open" && phase !== "ready") return null;
  return stageOfPhase(shape, "active") ?? null;
}

/** Graduation can ever apply: not a note, not a holding container, complete and not graduated yet. */
export function canGraduate(shape: WorkspaceShape, item: RuleItem): boolean {
  const role = roleOfKind(shape, item.kind);
  if (item.container || !role || role === "note" || item.graduated || item.archived) return false;
  return isCompleteIn(shape, item.stage);
}

/**
 * Ready to graduate (never automatic):
 *  deliverable  at least one child and all complete.
 *  container    not standing; every child deliverable graduated; with no child deliverable, the same rule as a deliverable
 *               over its loose units (signed 2 Dec: loose units count as children).
 *  unit         complete, and loose: no parent, or under a holding container.
 */
export function readyToGraduate(shape: WorkspaceShape, item: RuleItem | undefined, all: readonly RuleItem[]): boolean {
  if (!item || item.container || item.graduated || item.archived) return false;
  const role = roleOfKind(shape, item.kind);
  const kids = all.filter((i) => i.partOf === item.id);
  if (role === "deliverable") return kids.length > 0 && kids.every((k) => childComplete(shape, k));
  if (role === "container") {
    if (item.standing) return false;
    const deliverables = kids.filter((k) => roleOfKind(shape, k.kind) === "deliverable");
    if (deliverables.length > 0) return deliverables.every((d) => !!d.graduated);
    const units = kids.filter((k) => roleOfKind(shape, k.kind) === "unit");
    return units.length > 0 && units.every((u) => childComplete(shape, u));
  }
  if (role === "unit") {
    const parent = item.partOf ? all.find((p) => p.id === item.partOf) : undefined;
    return (!parent || !!parent.container) && isCompleteIn(shape, item.stage);
  }
  return false;
}

// ── starting work (F6-10) ───────────────────────────────────────────────────

export type StartCode = "not_startable" | "not_ready" | "placement" | "needs_criteria" | "assign_gate";

export type StartPlan =
  /** `to`: the active-phase stage to move to (null: already active). `assign`: the gate is open and the item is another wolf's, so starting also assigns it. */
  | { ok: true; to: string | null; assign: boolean }
  | { ok: false; code: StartCode; message: string };

/**
 * Starting an item (what claim does today; F7 replaces it with `PUT /v1/work/:id/hold`). It goes through the same rules as any
 * other change, with no hold on the item: only a unit starts; it must sit where placement allows; it must be in the ready or
 * active phase; entering the active phase obeys the transition rules (criteria); and it is the wolf's own assignment, or, when
 * the `reassign` gate is `none`, taken over. With the gate at `owner` another wolf's item is refused: reassigning needs the owner.
 */
export function startPlan(shape: WorkspaceShape, item: RuleItem, parent: RuleItem | null, wolf: string, lookup?: Lookup): StartPlan {
  const refuse = (code: StartCode, message: string): StartPlan => ({ ok: false, code, message });
  if (item.container || roleOfKind(shape, item.kind) !== "unit") return refuse("not_startable", `${an(item.kind)} cannot be started (units only)`);
  if (item.graduated) return refuse("not_startable", `${item.id} is graduated`);
  const placement = placementError(shape, item, parent, lookup);
  if (placement) return refuse("placement", placement);
  const phase = phaseOfStage(shape, item.stage);
  if (phase !== "ready" && phase !== "active") return refuse("not_ready", `${item.id} is in stage ${item.stage}; only items in the ready or active phase can be started`);
  const mine = item.assignee === wolf;
  // An unassigned item is not a reassignment: starting it assigns it to the starter (the old claim behaviour).
  if (!mine && item.assignee && shape.gates.reassign === "owner") return refuse("assign_gate", `${item.id} is assigned to ${item.assignee || "nobody"}; starting it as ${wolf} needs the owner (the reassign gate)`);
  let to: string | null = null;
  if (phase === "ready") {
    to = stageOfPhase(shape, "active") ?? null;
    if (!to) return refuse("not_ready", "this workspace has no active stage");
    const t = transitionError(shape, item, to, { actor: { id: wolf, owner: false } });
    if (t) return refuse(t.code === "needs_criteria" ? "needs_criteria" : "not_ready", t.message);
  }
  return { ok: true, to, assign: !mine };
}
