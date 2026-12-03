/**
 * work-ops — pure operations for the Factory work layer.
 *
 * Each op produces WorkEvent(s) and optionally materializes the .md file.
 * The caller appends events to the ledger and commits files — these functions
 * are side-effect-free building blocks.
 */
import { shipDecision, type RuleItem, type WorkspaceShape } from "@wolfpack/work";
import { existsSync, readFileSync } from "node:fs";
import { atomicWrite } from "@wolfpack/engine";
import { type KbRoots, workDir, workLedgerFile } from "../shared/index.js";
import { workId, now } from "../shared/ids.js";
import {
  type WorkItem,
  type WorkEvent,
  type WorkId,
  type WolfId,
  type LinkRel,
  KB_WORKSPACE,
  foldWork,
  assertAdvanceable,
  isBindable,
  placementError,
  dependencyError,
  INBOX_TITLE,
  kindOfRole,
  activeStageName,
  doneStageName,
  stageNameOfPhase,
  roleOfWorkKind,
  WORK_LINK_RELS,
} from "../schema/work.js";
import { type DomainId, type Slug, type IsoDate } from "../schema/knowledge.js";
import {
  appendWorkLedger,
  commitWorkItem,
  deleteWorkItemFile,
  loadWorkState,
  readWorkLedger,
  resolveWorkItem,
} from "./work-store.js";

// ── feature auto-ship ───────────────────────────────────────────────────────

/**
 * Keep a deliverable's stage honest about its children (the one ship rule, `shipDecision` in @wolfpack/work): when every
 * child is done or cancelled the deliverable moves to the done phase (ready to graduate); when a shipped deliverable has an
 * open child again it goes back to the active phase. The roll-up climbs: a deliverable that ships or reopens re-checks its own
 * parent, so nested deliverables reach the top. Emits ordinary staged + noted events (auditable) and only when the stage
 * actually changes, so repeated calls never duplicate events.
 */
export function syncFeatureStage(roots: KbRoots, featureId: string | null | undefined, shape: WorkspaceShape = KB_WORKSPACE): WorkEvent[] {
  if (!featureId) return [];
  const items = loadWorkState(roots);
  const feature = items.get(featureId as WorkId);
  if (!feature) return [];
  const kids = Array.from(items.values()).filter((i) => i.partOf === feature.id);
  const move = shipDecision(shape, feature as unknown as RuleItem, kids as unknown as RuleItem[]);
  if (!move) return [];

  const at = now();
  const events: WorkEvent[] = [
    { type: "work.staged", id: feature.id, at, to: move.to as WorkItem["stage"] },
    { type: "work.noted", id: feature.id, at, text: move.text },
  ];
  appendWorkLedger(roots, events);
  const updated = loadWorkState(roots).get(feature.id)!;
  commitWorkItem(roots, updated, resolveWorkItem(roots, feature.domain as string, feature.id)?.body);
  return [...events, ...syncFeatureStage(roots, feature.partOf, shape)];
}

// ── closed parents ──────────────────────────────────────────────────────────

/** Typed refusal: the target parent already graduated or is archived. `code` is stable for mappers (hubd, agent tools). */
export class ParentClosedError extends Error {
  readonly code = "parent_closed";
  constructor(message: string) { super(message); this.name = "ParentClosedError"; }
}

/** Refuse a parent that graduated or is archived (so its knowledge/closure is not orphaned). A container (the Inbox) is never closed. */
function assertParentOpen(parent: WorkItem | null): void {
  if (!parent || parent.container) return;
  const why = parent.graduated ? `has graduated (${parent.graduated})` : parent.archived ? "is archived" : null;
  if (why) throw new ParentClosedError(`${parent.id} "${parent.title}" ${why}; file this under an open feature or the Inbox`);
}

// ── create ──────────────────────────────────────────────────────────────────

export interface CreateWorkInput {
  kind: WorkItem["kind"];
  domain: string;
  title: string;
  assignee: string;
  area?: string | null;
  partOf?: string | null;
  successCriteria?: string | null;
  stage?: WorkItem["stage"];
  /** Holding container (the per-domain Inbox). Use ensureInbox, not this. */
  container?: boolean;
  /** Initiatives only: never completes (see WorkItem.standing). */
  standing?: boolean;
}

export interface CreateWorkResult {
  id: WorkId;
  event: WorkEvent;
  item: WorkItem;
}

function slugifyArea(s: string | null | undefined): Slug | null {
  if (!s) return null;
  const slug = s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return slug ? (slug as unknown as Slug) : null;
}

/**
 * Create a work item. The hierarchy is enforced here, so every caller (TUI,
 * wizard, agent tools) follows it: a task/issue/spike with no parent is filed
 * in its domain's Inbox; anything else that breaks the hierarchy throws.
 */
export function createWork(roots: KbRoots, input: CreateWorkInput): CreateWorkResult {
  let partOf = input.partOf?.trim() || null; // blank means "no parent"
  if (!partOf && isBindable({ kind: input.kind })) {
    partOf = ensureInbox(roots, input.domain, input.assignee).id;
  }
  const parent = partOf ? loadWorkState(roots).get(partOf as WorkId) ?? null : null;
  if (partOf && !parent) throw new Error(`parent work item ${partOf} not found`);
  assertParentOpen(parent);
  const err = placementError(
    { kind: input.kind, domain: input.domain as DomainId, container: input.container },
    parent,
    KB_WORKSPACE,
    (pid) => loadWorkState(roots).get(pid as WorkId)
  );
  if (err) throw new Error(`Cannot create "${input.title}": ${err}`);
  // a kind with its own stage set (the note kind) can only start in one of them
  const allowed = KB_WORKSPACE.kinds.find((k) => k.name === input.kind)?.stages;
  if (input.stage && allowed && !allowed.includes(input.stage)) {
    throw new Error(`Cannot create "${input.title}": ${aKind(input.kind)} cannot be in stage "${input.stage}" (allowed: ${allowed.join(", ")})`);
  }

  const id = workId(input.domain) as WorkId;
  const event: WorkEvent = {
    type: "work.created",
    id,
    at: now(),
    kind: input.kind as WorkItem["kind"],
    domain: input.domain as DomainId,
    title: input.title,
    assignee: input.assignee as WolfId,
    area: slugifyArea(input.area),
    partOf: partOf as WorkId | null,
    successCriteria: input.successCriteria ?? null,
    stage: (input.stage ?? stageNameOfPhase("open", input.kind, KB_WORKSPACE, "last")) as WorkItem["stage"],
    container: input.container ?? false,
  };

  if (input.standing && roleOfWorkKind(input.kind) !== "container") {
    throw new Error(`Cannot create "${input.title}": only ${standingKindPhrase()} can be standing`);
  }
  const events: WorkEvent[] = [event];
  if (input.standing) events.push({ type: "work.standing", id, at: event.at, standing: true });

  appendWorkLedger(roots, events);
  const items = loadWorkState(roots);
  const item = items.get(id);
  if (!item) throw new Error(`Failed to create work item ${id} — event did not fold`);
  commitWorkItem(roots, item);
  if (partOf) syncFeatureStage(roots, partOf);
  return { id, event, item };
}

// ── standing ──────────────────────────────────────────────────────────────────────

const aKind = (kind: string): string => `${/^[aeiou]/i.test(kind) ? "an" : "a"} ${kind}`;
/** Only a container-role kind can be standing; the message names it from the shape. */
const standingKindPhrase = (): string => aKind(kindOfRole("container"));

/** Mark or unmark an initiative as standing: it never completes, its
 *  features keep updating its entry as they graduate. */
export function setStanding(
  roots: KbRoots,
  id: string,
  standing: boolean,
): { event: WorkEvent; item: WorkItem } {
  const item = loadWorkState(roots).get(id as WorkId);
  if (!item) throw new Error(`work item ${id} not found`);
  if (roleOfWorkKind(item.kind) !== "container") throw new Error(`${item.title} is ${aKind(item.kind)}; only ${standingKindPhrase()} can be standing`);

  const event: WorkEvent = { type: "work.standing", id: id as WorkId, at: now(), standing };
  appendWorkLedger(roots, [event]);
  const updated = loadWorkState(roots).get(id as WorkId)!;
  commitWorkItem(roots, updated, resolveWorkItem(roots, item.domain as string, id)?.body);
  return { event, item: updated };
}

// ── inbox ───────────────────────────────────────────────────────────────────

/** The domain's Inbox (a container feature for strays), created on first use. */
export function ensureInbox(roots: KbRoots, domain: string, assignee: string): WorkItem {
  for (const item of loadWorkState(roots).values()) {
    if (item.container && item.domain === domain) return item;
  }
  return createWork(roots, {
    kind: kindOfRole("deliverable") as WorkItem["kind"],
    domain,
    title: INBOX_TITLE,
    assignee,
    container: true,
    stage: activeStageName() as WorkItem["stage"],
  }).item;
}

// ── move ────────────────────────────────────────────────────────────────────

/** Re-parent an item (null = no parent), validated against the hierarchy. */
export function moveWork(
  roots: KbRoots,
  id: string,
  partOf: string | null,
): { event: WorkEvent | null; item: WorkItem } {
  const items = loadWorkState(roots);
  const item = items.get(id as WorkId);
  if (!item) throw new Error(`work item ${id} not found`);
  if (item.container) throw new Error(`${item.title} is a holding container and cannot be moved`);
  const target = partOf?.trim() || null;
  if (target === item.id) throw new Error("an item cannot be its own parent");
  if ((item.partOf ?? null) === target) return { event: null, item };

  const parent = target ? items.get(target as WorkId) ?? null : null;
  if (target && !parent) throw new Error(`parent work item ${target} not found`);
  assertParentOpen(parent);
  const err = placementError(item, parent, KB_WORKSPACE, (pid) => items.get(pid as WorkId));
  if (err) throw new Error(`Cannot move "${item.title}": ${err}`);

  const event: WorkEvent = { type: "work.moved", id: item.id, at: now(), partOf: target as WorkId | null };
  appendWorkLedger(roots, [event]);
  const updated = loadWorkState(roots).get(item.id)!;
  commitWorkItem(roots, updated, resolveWorkItem(roots, item.domain as string, id)?.body);
  syncFeatureStage(roots, item.partOf);
  syncFeatureStage(roots, target);
  return { event, item: updated };
}

// ── graduate ────────────────────────────────────────────────────────────────

/** Record that an item graduated into the KB (no-op if it already has). */
export function graduateWork(roots: KbRoots, id: string): { event: WorkEvent | null; item: WorkItem } {
  const item = loadWorkState(roots).get(id as WorkId);
  if (!item) throw new Error(`work item ${id} not found`);
  if (item.graduated) return { event: null, item };
  const event: WorkEvent = { type: "work.graduated", id: item.id, at: now() };
  appendWorkLedger(roots, [event]);
  const updated = loadWorkState(roots).get(item.id)!;
  commitWorkItem(roots, updated, resolveWorkItem(roots, item.domain as string, id)?.body);
  return { event, item: updated };
}

// ── archive (a flag, F6-11) ─────────────────────────────────────────────────

/** Archive an item: hide it and close its Record. A flag; the stage stays where it was. No-op if already archived. */
export function archiveWork(roots: KbRoots, id: string): { event: WorkEvent | null; item: WorkItem } {
  const item = loadWorkState(roots).get(id as WorkId);
  if (!item) throw new Error(`work item ${id} not found`);
  if (item.archived) return { event: null, item };
  const event: WorkEvent = { type: "work.archived", id: item.id, at: now() };
  appendWorkLedger(roots, [event]);
  const updated = loadWorkState(roots).get(item.id)!;
  commitWorkItem(roots, updated, resolveWorkItem(roots, item.domain as string, id)?.body);
  syncFeatureStage(roots, item.partOf);
  return { event, item: updated };
}

/**
 * F6-11 migration: turn the legacy `archived` stage into the flag. A `work.staged` line to `archived` becomes `work.archived` (the
 * stage is then the last one before archiving, which the fold already holds); a `work.created` line at stage `archived` is created
 * at `shipped` (the fallback: nothing came before) and followed by `work.archived`. Every other line is kept byte for byte, the
 * ledger is replaced atomically, and the affected items' files are rewritten. Idempotent: a migrated ledger has no such line. A rerun on a
 * clean ledger also re-renders any archived item whose file lacks the flag (the ledger was rewritten, then a crash skipped the files).
 */
export function migrateArchivedStages(roots: KbRoots, opts: { dryRun?: boolean } = {}): { migrated: string[] } {
  const file = workLedgerFile(roots);
  if (!existsSync(file)) return { migrated: [] };
  const migrated = new Set<string>();
  const out: string[] = [];
  for (const line of readFileSync(file, "utf-8").split("\n")) {
    if (!line.trim()) continue;
    let ev: Record<string, unknown> | undefined;
    try { ev = JSON.parse(line) as Record<string, unknown>; } catch { ev = undefined; }
    if (ev && ev.type === "work.staged" && ev.to === "archived") {
      const { to: _to, ...rest } = ev;
      migrated.add(String(ev.id));
      out.push(JSON.stringify({ ...rest, type: "work.archived" }));
    } else if (ev && ev.type === "work.created" && ev.stage === "archived") {
      migrated.add(String(ev.id));
      out.push(JSON.stringify({ ...ev, stage: doneStageName() }));
      const { type: _t, kind: _k, domain: _d, title: _ti, assignee: _a, area: _ar, partOf: _p, successCriteria: _s, stage: _st, container: _c, ...attr } = ev;
      out.push(JSON.stringify({ ...attr, type: "work.archived" }));
    } else out.push(line);
  }
  if (migrated.size === 0 && !opts.dryRun) {
    // Crash repair: the ledger was rewritten but the item files were not. An archived item whose file lacks the flag is re-rendered.
    const repaired: string[] = [];
    for (const item of loadWorkState(roots).values()) {
      if (!item.archived) continue;
      const resolved = resolveWorkItem(roots, item.domain as string, item.id);
      if (resolved && !resolved.item.archived) {
        commitWorkItem(roots, item, resolved.body);
        repaired.push(item.id);
      }
    }
    return { migrated: repaired };
  }
  if (migrated.size === 0 || opts.dryRun) return { migrated: opts.dryRun ? [...migrated] : [] };
  atomicWrite(file, out.join("\n") + "\n");
  const items = loadWorkState(roots);
  for (const id of migrated) {
    const item = items.get(id as WorkId);
    if (item) commitWorkItem(roots, item, resolveWorkItem(roots, item.domain as string, id)?.body);
  }
  return { migrated: [...migrated] };
}

// ── stage ───────────────────────────────────────────────────────────────────

/** Who moves the item, for the waiting-exit rule. Absent = a system caller (no actor check). */
export interface StageActor {
  id: string;
  owner: boolean;
}

/** The stage an item was in before it entered its current stage, from the event log (undefined when it never left another). */
function priorStageOf(roots: KbRoots, id: string): string | undefined {
  let prior: string | undefined;
  let current: string | undefined;
  for (const e of readWorkLedger(roots)) {
    if (e.id !== id) continue;
    if (e.type === "work.created") current = String(e.stage ?? stageNameOfPhase("open", String(e.kind), KB_WORKSPACE, "last"));
    else if (e.type === "work.staged" && String(e.to) !== current) {
      prior = current;
      current = String(e.to);
    }
  }
  return prior;
}

export function stageWork(
  roots: KbRoots,
  id: string,
  to: string,
  actor?: StageActor,
): { event: WorkEvent | null; item: WorkItem } {
  const items = loadWorkState(roots);
  const item = items.get(id as WorkId);
  if (!item) throw new Error(`work item ${id} not found`);
  // Already there: record nothing (no duplicate transition events).
  if (item.stage === to) return { event: null, item };

  const err = assertAdvanceable(item, to, KB_WORKSPACE, { actor, priorStage: priorStageOf(roots, id) });
  if (err) throw new Error(err);

  const event: WorkEvent = {
    type: "work.staged",
    id: id as WorkId,
    at: now(),
    to: to as WorkItem["stage"],
  };

  appendWorkLedger(roots, [event]);
  const updated = loadWorkState(roots).get(id as WorkId)!;
  commitWorkItem(roots, updated, resolveWorkItem(roots, item.domain as string, id)?.body);
  syncFeatureStage(roots, item.partOf);
  return { event, item: updated };
}

// ── assign ──────────────────────────────────────────────────────────────────

export function assignWork(
  roots: KbRoots,
  id: string,
  assignee: string,
): { event: WorkEvent; item: WorkItem } {
  const items = loadWorkState(roots);
  const item = items.get(id as WorkId);
  if (!item) throw new Error(`work item ${id} not found`);

  const event: WorkEvent = {
    type: "work.assigned",
    id: id as WorkId,
    at: now(),
    assignee: assignee as WolfId,
  };

  appendWorkLedger(roots, [event]);
  const updated = loadWorkState(roots).get(id as WorkId)!;
  commitWorkItem(roots, updated, resolveWorkItem(roots, item.domain as string, id)?.body);
  return { event, item: updated };
}

// ── note ────────────────────────────────────────────────────────────────────

export function noteWork(
  roots: KbRoots,
  id: string,
  text: string,
): { event: WorkEvent; item: WorkItem } {
  const items = loadWorkState(roots);
  const item = items.get(id as WorkId);
  if (!item) throw new Error(`work item ${id} not found`);

  const event: WorkEvent = {
    type: "work.noted",
    id: id as WorkId,
    at: now(),
    text,
  };

  appendWorkLedger(roots, [event]);
  const updated = loadWorkState(roots).get(id as WorkId)!;
  commitWorkItem(roots, updated, resolveWorkItem(roots, item.domain as string, id)?.body);
  return { event, item: updated };
}

// ── link ────────────────────────────────────────────────────────────────────

/**
 * Add a link. depends_on / blocks are validated by dependencyError (same scope,
 * no cycles); `A blocks B` is recorded as `B depends_on A`, so dependsOn is the
 * single source of truth for ordering and blocking.
 */
export function linkWork(
  roots: KbRoots,
  id: string,
  rel: string,
  target: string,
): { event: WorkEvent | null; item: WorkItem } {
  if (!(WORK_LINK_RELS as readonly string[]).includes(rel)) {
    throw new Error(`work items only link to each other (${WORK_LINK_RELS.join(", ")}); "${rel}" is not supported`);
  }
  const items = loadWorkState(roots);
  const item = items.get(id as WorkId);
  if (!item) throw new Error(`work item ${id} not found`);

  let from = item;
  let to = target;
  let relation = rel as LinkRel;
  if (rel === "depends_on" || rel === "blocks") {
    const other = items.get(target as WorkId);
    if (!other) throw new Error(`work item ${target} not found`);
    if (rel === "blocks") [from, to, relation] = [other, item.id as string, "depends_on"];
    const prereq = items.get(to as WorkId)!;
    if ((from.dependsOn ?? []).includes(prereq.id)) return { event: null, item };
    const err = dependencyError(from, prereq, [...items.values()]);
    if (err) throw new Error(`Cannot add dependency: ${err}`);
  }

  const event: WorkEvent = {
    type: "work.linked",
    id: from.id,
    at: now(),
    rel: relation,
    target: to,
  };

  appendWorkLedger(roots, [event]);
  const updated = loadWorkState(roots).get(from.id)!;
  commitWorkItem(roots, updated, resolveWorkItem(roots, from.domain as string, from.id)?.body);
  return { event, item: updated };
}

/** Remove a link (no-op if it is not there). */
export function unlinkWork(
  roots: KbRoots,
  id: string,
  rel: string,
  target: string,
): { event: WorkEvent | null; item: WorkItem } {
  const item = loadWorkState(roots).get(id as WorkId);
  if (!item) throw new Error(`work item ${id} not found`);
  const field = { depends_on: "dependsOn", blocks: "blocks" }[rel] as "dependsOn" | "blocks" | undefined;
  if (!field) throw new Error(`work items only link to each other (${WORK_LINK_RELS.join(", ")}); "${rel}" is not supported`);
  if (!(item[field] as readonly string[]).includes(target)) return { event: null, item };

  const event: WorkEvent = { type: "work.unlinked", id: item.id, at: now(), rel: rel as LinkRel, target };
  appendWorkLedger(roots, [event]);
  const updated = loadWorkState(roots).get(item.id)!;
  commitWorkItem(roots, updated, resolveWorkItem(roots, item.domain as string, id)?.body);
  return { event, item: updated };
}

// ── update criteria ─────────────────────────────────────────────────────────

export function setCriteria(
  roots: KbRoots,
  id: string,
  successCriteria: string,
): { event: WorkEvent; item: WorkItem } {
  const items = loadWorkState(roots);
  const item = items.get(id as WorkId);
  if (!item) throw new Error(`work item ${id} not found`);

  const event: WorkEvent = {
    type: "work.criteria",
    id: id as WorkId,
    at: now(),
    successCriteria,
  };

  appendWorkLedger(roots, [event]);
  const updated = loadWorkState(roots).get(id as WorkId)!;
  commitWorkItem(roots, updated, resolveWorkItem(roots, item.domain as string, id)?.body);
  return { event, item: updated };
}

// ── retitle ─────────────────────────────────────────────────────────────────

export function retitleWork(
  roots: KbRoots,
  id: string,
  title: string,
): { event: WorkEvent; item: WorkItem } {
  const items = loadWorkState(roots);
  const item = items.get(id as WorkId);
  if (!item) throw new Error(`work item ${id} not found`);

  const event: WorkEvent = {
    type: "work.retitled",
    id: id as WorkId,
    at: now(),
    title,
  };

  appendWorkLedger(roots, [event]);
  const updated = loadWorkState(roots).get(id as WorkId)!;
  commitWorkItem(roots, updated, resolveWorkItem(roots, item.domain as string, id)?.body);
  return { event, item: updated };
}

// ── schedule ──────────────────────────────────────────────────────────────

/**
 * Pin a work item to a calendar slot. Default duration is 60 min when a
 * scheduledFor is set without one. Pass scheduledFor=null to unschedule
 * (durationMinutes is forced to null in that case).
 *
 * scheduledFor format: "YYYY-MM-DD HH:MM" (local, no TZ). Minutes are whole.
 */
export function scheduleWork(
  roots: KbRoots,
  id: string,
  input: { scheduledFor: string | null; durationMinutes?: number | null },
): { event: WorkEvent; item: WorkItem } {
  const items = loadWorkState(roots);
  const item = items.get(id as WorkId);
  if (!item) throw new Error(`work item ${id} not found`);

  const scheduledFor = input.scheduledFor;
  const durationMinutes = scheduledFor === null
    ? null
    : (input.durationMinutes ?? 60);

  const event: WorkEvent = {
    type: "work.scheduled",
    id: id as WorkId,
    at: now(),
    scheduledFor,
    durationMinutes,
  };

  appendWorkLedger(roots, [event]);
  const updated = loadWorkState(roots).get(id as WorkId)!;
  commitWorkItem(roots, updated, resolveWorkItem(roots, item.domain as string, id)?.body);
  return { event, item: updated };
}

// ── delete ─────────────────────────────────────────────────────────────────

export interface DeleteWorkResult {
  events: WorkEvent[];
  items: WorkItem[];
}

export function deleteWork(roots: KbRoots, id: string): DeleteWorkResult {
  const items = loadWorkState(roots);
  const root = items.get(id as WorkId);
  if (!root) throw new Error(`work item ${id} not found`);

  const toDelete: WorkItem[] = [];
  const seen = new Set<WorkId>();
  const collect = (item: WorkItem) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    toDelete.push(item);
    for (const child of items.values()) {
      if (child.partOf === item.id) collect(child);
    }
  };
  collect(root);

  const at = now();
  const events: WorkEvent[] = toDelete.map((item) => ({
    type: "work.deleted",
    id: item.id,
    at,
  }));

  appendWorkLedger(roots, events);
  for (const item of toDelete) deleteWorkItemFile(roots, item);
  return { events, items: toDelete };
}

// ── list / query ────────────────────────────────────────────────────────────

export interface WorkQuery {
  domain?: string;
  assignee?: string;
  area?: string;
  stage?: string;
  kind?: string;
  partOf?: string;
}

/** The items matching every field the query sets, in input order. Pure: shared by queryWork and the hub's Work API proxy so the two cannot drift. */
export function filterWork<T extends Readonly<WorkItem>>(items: Iterable<T>, query: WorkQuery = {}): T[] {
  const out: T[] = [];
  for (const item of items) {
    if (query.domain && item.domain !== query.domain) continue;
    if (query.assignee && item.assignee !== query.assignee) continue;
    if (query.area && item.area !== query.area) continue;
    if (query.stage && item.stage !== query.stage) continue;
    if (query.kind && item.kind !== query.kind) continue;
    if (query.partOf && item.partOf !== query.partOf) continue;
    out.push(item);
  }
  return out;
}

export function queryWork(roots: KbRoots, query: WorkQuery = {}): WorkItem[] {
  return filterWork(loadWorkState(roots).values(), query);
}

export function getWorkTree(roots: KbRoots, rootId: string): WorkItem[] {
  const all = loadWorkState(roots);
  const result: WorkItem[] = [];
  const collect = (id: WorkId) => {
    const item = all.get(id);
    if (!item) return;
    result.push(item);
    for (const [childId, child] of all) {
      if (child.partOf === id) collect(childId);
    }
  };
  collect(rootId as WorkId);
  return result;
}
