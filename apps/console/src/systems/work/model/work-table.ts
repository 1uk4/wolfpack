/**
 * THE WORK VIEW'S ROW MODEL (pure, browser-safe, deterministic): the domain's work items from the Work API become a
 * tree of initiative groups → feature rows → task rows, each with its progress, its sibling dependencies (drawn as
 * gutter lanes by work-connectors.ts) and its stage label. Siblings are ordered by dependency layer (layerOrder).
 * The "Inbox" group holds everything outside an initiative, with the domain's Inbox container flattened into it. Sorting, the graduated toggle and the fuzzy search all happen here so the component only
 * draws. Stage text comes from the graph pane's `stageLabel`, so both surfaces say "shipped · ready to graduate" alike.
 */

import { cronWords } from "../../../shared/cron-words";
import { fuzzyScore } from "./fuzzy";
import { isCompleteStage, isDoneStage, stageLabel } from "./index";
import { isActiveStage, isContainerKind, isDeliverableKind, isUnitKind, kindOfRole, stageRank } from "./roles";
import { graduateState, NO_GRADUATE, type GraduateState } from "./graduate";
import type { WorkRow as WorkListItem } from "../../../shared/sdk";

export type WorkSortCol = "name" | "stage" | "created";
export interface WorkSort {
  col: WorkSortCol;
  /** 1 = ascending (A→Z, stage order, oldest first, least done first), -1 = descending. */
  dir: 1 | -1;
}

/** Active work first (the owner's default); `created` breaks ties. */
export const DEFAULT_WORK_SORT: WorkSort = { col: "stage", dir: 1 };

/** The direction a column starts in when first clicked. */
const firstSortDir = (col: WorkSortCol): 1 | -1 => (col === "created" ? -1 : 1);

/** A header click: the active column flips its direction, another column starts in its own first direction. */
export const nextWorkSort = (cur: WorkSort, col: WorkSortCol): WorkSort =>
  cur.col === col ? { col, dir: cur.dir === 1 ? -1 : 1 } : { col, dir: firstSortDir(col) };

/** Stage order for the default sort (by phase: active, done, then the pipeline's front; see roles.ts). */
export { stageRank };

/** How a chip is drawn: shipped greyed, blocked ringed, ready-to-graduate with the heavy ring. */
type ChipState = "ready" | "blocked" | "shipped" | "building" | "plain";

export interface Chip {
  id: string;
  title: string;
  stage: string;
  state: ChipState;
}

interface DepNote {
  id: string;
  title: string;
}

interface ProgressCell {
  shipped: number;
  total: number;
  /** "4/9 shipped" */
  label: string;
}

/**
 * The table's own row vocabulary (the row's data-kind and its styling hook): one word per ROLE, never read off a kind name.
 * container → a group row, deliverable → a feature-like row, unit → a task-like row.
 */
const ROW_OF_ROLE = { container: "initiative", deliverable: "feature", unit: "task" } as const;
type RowKind = (typeof ROW_OF_ROLE)[keyof typeof ROW_OF_ROLE];
const DELIVERABLE_ROW: RowKind = ROW_OF_ROLE.deliverable;
const UNIT_ROW: RowKind = ROW_OF_ROLE.unit;

export interface TableRow {
  /** The work id; "" for the synthetic Inbox group. */
  id: string;
  /** Unique across the table (expansion state keys on it). */
  key: string;
  kind: RowKind;
  /** The Work API kind ("task", "issue", "idea", …). */
  workKind: string;
  depth: 0 | 1 | 2;
  title: string;
  stage: string;
  stageLabel: string;
  assignee: string;
  /** The owner may set the assignee here: a feature row or a loose task (depth 1). A feature's child tasks follow its assignee, so they get no control. */
  assignable: boolean;
  /** YYYY-MM-DD, "" when unknown. */
  created: string;
  progress: ProgressCell | null;
  /** The dependsOn ids that are siblings of this row (same parent): drawn as gutter lanes. */
  dependsOn: string[];
  /** Dependencies outside the row's parent (or domain): a small "↖ title" note instead of a lane. */
  notes: DepNote[];
  /** The row as the conclusion of its dependency line; null for initiative groups. */
  self: Chip | null;
  /** Graduated into the KB (shown greyed, only present with the toggle on). */
  graduated: boolean;
  /** Archived (the flag). Greyed like a graduated row; a graduated item is archived too, so `graduated` is what tells them apart. */
  archived: boolean;
  /** The Graduate button: shown on live features, enabled when ready (judged on ALL its tasks, whatever the search kept). */
  graduate: GraduateState;
  /** A loop item: its schedule in words and whether it is on. Null for any other row. */
  loop: { when: string; enabled: boolean } | null;
  /** The domain's "Loops" initiative: the loop count (folded by default, an "Open in Loops" link beside it). Null for other rows. */
  loopsGroup: { count: number } | null;
  children: TableRow[];
  /** Searching: a descendant matched, so this row opens by itself. */
  autoExpand: boolean;
}

export interface WorkTableOptions {
  showGraduated?: boolean;
  query?: string;
  sort?: WorkSort;
}

export interface WorkTable {
  groups: TableRow[];
  /** Rows (features and tasks) that survive the filters. */
  count: number;
  searching: boolean;
}

/** Key (and data-testid suffix) of the Inbox group; the value predates the rename from "No initiative". */
export const INBOX_KEY = "no-initiative";
export const NO_INITIATIVE_KEY = INBOX_KEY;
const INBOX_TITLE = "Inbox";

/**
 * A domain's Inbox container: the container FLAG, nothing else (never the title or the kind; a real feature titled Inbox is an
 * ordinary item). Its children are flattened into the Inbox group; it never becomes a row itself.
 */
const isInboxContainer = (it: WorkListItem): boolean => it.container === true;

/** Graduated into the KB: the item carries its graduation date. */
const isGraduated = (it: WorkListItem): boolean => it.graduated != null;
/** Archived: the flag (graduation sets it, and so can an owner archive on its own). */
const isArchived = (it: WorkListItem): boolean => it.archived === true;
/** Out of the live board: graduated or archived. Hidden unless the toggle is on, greyed when shown. */
const isRetired = (it: WorkListItem): boolean => isGraduated(it) || isArchived(it);

export interface MoveOption {
  /** The new parent's id; null = no parent. */
  to: string | null;
  label: string;
  /** The drop target is the Inbox group (tasks: the Inbox; features: no initiative), not a row. */
  inbox: boolean;
}

/**
 * Where the owner may move an item (the drop targets and the "Move to…" menu, one rule): a live task goes to another live feature or
 * the Inbox (the Inbox container's id, or null when the domain has none); a live feature goes under another live initiative, or to none.
 * The current parent is left out. Nothing else moves (initiatives, issues, spikes, ideas, graduated or archived items).
 */
export function moveOptions(items: readonly WorkListItem[], id: string): MoveOption[] {
  const it = items.find((x) => x.id === id);
  // The Inbox is the container flag only: a real feature titled "Inbox" is an ordinary target.
  const isBox = (x: WorkListItem): boolean => x.container === true;
  if (!it || isRetired(it) || isBox(it)) return [];
  const live = (x: WorkListItem): boolean => !isRetired(x) && !isBox(x);
  const inboxId = items.find(isBox)?.id;
  if (isUnitKind(it.kind)) {
    const out: MoveOption[] = items
      .filter((x) => isDeliverableKind(x.kind) && live(x) && x.id !== it.partOf)
      .map((x) => ({ to: x.id, label: x.title, inbox: false }));
    const parent = it.partOf ? items.find((x) => x.id === it.partOf) : undefined;
    // Only when a container exists: the hub refuses a task with no parent and never creates the Inbox.
    if (parent && !isBox(parent) && inboxId !== undefined) out.push({ to: inboxId, label: "Inbox (no feature)", inbox: true });
    return out;
  }
  if (isDeliverableKind(it.kind)) {
    const out: MoveOption[] = items
      .filter((x) => isContainerKind(x.kind) && live(x) && x.id !== it.partOf)
      .map((x) => ({ to: x.id, label: x.title, inbox: false }));
    const parent = it.partOf ? items.find((x) => x.id === it.partOf) : undefined;
    if (parent && !isBox(parent)) out.push({ to: null, label: "No initiative", inbox: true });
    return out;
  }
  return [];
}

function chipOf(it: WorkListItem, blocked: ReadonlySet<string>): Chip {
  let state: ChipState = "plain";
  if (isDeliverableKind(it.kind) && isDoneStage(it.stage) && !isRetired(it)) state = "ready";
  else if (isCompleteStage(it.stage) || isRetired(it)) state = "shipped";
  else if (blocked.has(it.id)) state = "blocked";
  else if (isActiveStage(it.stage)) state = "building";
  return { id: it.id, title: it.title, stage: it.stage, state };
}

export function buildWorkTable(items: readonly WorkListItem[], opts: WorkTableOptions = {}): WorkTable {
  const showGraduated = opts.showGraduated ?? false;
  const sort = opts.sort ?? DEFAULT_WORK_SORT;
  const query = (opts.query ?? "").trim();
  const searching = query !== "";

  const byId = new Map(items.map((it) => [it.id, it] as const));
  // Hidden along with a graduated/archived ancestor (any depth); Inbox containers are not real parents.
  // Without the graduated toggle the hub leaves graduated and archived items out of the list but still sends their children, so a parent
  // missing from the payload is a retired one (a parent is always in the same workspace): hide the child with it, never drop it in the Inbox.
  const underGraduated = (it: WorkListItem): boolean => {
    if (!showGraduated && it.partOf && !byId.has(it.partOf)) return true;
    for (let p = it.partOf ? byId.get(it.partOf) : undefined, n = 0; p && !isInboxContainer(p) && n < 10; p = p.partOf ? byId.get(p.partOf) : undefined, n++)
      if (isRetired(p)) return true;
    return false;
  };
  const live = items.filter((it) => !isInboxContainer(it) && (showGraduated || (!isRetired(it) && !underGraduated(it))));
  const liveIds = new Set(live.map((it) => it.id));

  // A prerequisite that is not done blocks; one missing from the payload (hidden, other domain) does not.
  const blocked = new Set<string>();
  for (const it of items) {
    for (const d of it.dependsOn) {
      const dep = byId.get(d);
      if (dep && !isCompleteStage(dep.stage) && !isRetired(dep)) blocked.add(it.id);
    }
  }

  const kidsOf = new Map<string, WorkListItem[]>();
  for (const it of live) {
    const p = it.partOf && liveIds.has(it.partOf) ? it.partOf : null;
    if (p === null) continue;
    const list = kidsOf.get(p);
    if (list) list.push(it);
    else kidsOf.set(p, [it]);
  }

  const rowOf = (it: WorkListItem, depth: 1 | 2, kind: RowKind, sibIds: ReadonlySet<string>, underInitiative = false): TableRow => {
    const dependsOn = it.dependsOn.filter((d) => sibIds.has(d) && d !== it.id);
    const notes: DepNote[] = [];
    for (const d of it.dependsOn) {
      if (sibIds.has(d)) continue;
      const dep = byId.get(d);
      if (dep && !showGraduated && isRetired(dep)) continue;
      notes.push({ id: d, title: dep?.title ?? d });
    }
    const tasks = kind === DELIVERABLE_ROW ? (kidsOf.get(it.id) ?? []) : [];
    const taskIds = new Set(tasks.map((t) => t.id));
    const kids = tasks.map((t) => rowOf(t, 2, UNIT_ROW, taskIds));
    const shipped = tasks.filter((t) => isDoneStage(t.stage) || isRetired(t)).length;
    return {
      id: it.id,
      key: it.id,
      kind,
      workKind: it.kind,
      depth,
      title: it.title,
      stage: it.stage,
      stageLabel: stageLabel(it.stage, it.kind, { graduated: isGraduated(it), archived: it.archived === true }),
      assignee: it.assignee ?? "",
      // The owner can reassign features, and tasks that belong to no feature; not issues/spikes/ideas, a task directly under an initiative, or finished items.
      assignable: depth === 1 && (isDeliverableKind(it.kind) || (isUnitKind(it.kind) && !underInitiative)) && !isRetired(it),
      created: it.created ?? "",
      progress: kind === DELIVERABLE_ROW && tasks.length > 0 ? { shipped, total: tasks.length, label: `${shipped}/${tasks.length} shipped` } : null,
      dependsOn,
      notes,
      self: chipOf(it, blocked),
      graduated: isGraduated(it),
      archived: isArchived(it),
      graduate: graduateState(
        { kind: it.kind, stage: it.stage, graduated: isGraduated(it), archived: isArchived(it), container: it.container },
        kind === DELIVERABLE_ROW ? tasks.map((t) => ({ stage: t.stage, archived: t.archived })) : null,
        it.partOf ? (byId.get(it.partOf) ?? null) : null,
      ),
      loop: loopOf(it),
      loopsGroup: null,
      children: kids,
      autoExpand: false,
    };
  };

  const featureRows = (list: WorkListItem[], underInitiative = false): TableRow[] => {
    const sibIds = new Set(list.map((f) => f.id));
    return list.map((f) => rowOf(f, 1, isDeliverableKind(f.kind) ? DELIVERABLE_ROW : UNIT_ROW, sibIds, underInitiative));
  };

  const groups: TableRow[] = [];
  for (const init of live.filter((it) => isContainerKind(it.kind))) {
    const rows = featureRows(kidsOf.get(init.id) ?? [], true);
    groups.push(groupOf(items, init, rows, init.title, init.id, init.id));
  }
  // Everything not under a live feature or initiative: loose features, and loose tasks/ideas as leaf rows.
  const placed = (it: WorkListItem): boolean => {
    const p = it.partOf ? byId.get(it.partOf) : undefined;
    return !!p && liveIds.has(p.id) && (isDeliverableKind(p.kind) || isContainerKind(p.kind));
  };
  const loose = live.filter((it) => !isContainerKind(it.kind) && !placed(it));
  if (loose.length > 0) groups.push(groupOf(items, null, featureRows(loose), INBOX_TITLE, "", INBOX_KEY));

  const filtered = searching ? groups.map((g) => prune(g, query)).filter((g): g is TableRow => g !== null) : groups;
  sortRows(filtered, sort);
  const count = filtered.reduce((n, g) => n + countRows(g.children), 0);
  return { groups: filtered, count, searching };
}

const LOOPS_TITLE = "Loops";
/** The loop block a list row may carry (the list schema passes unknown fields through). */
function loopOf(it: WorkListItem): TableRow["loop"] {
  const l = (it as { loop?: { repeat?: unknown; enabled?: unknown } }).loop;
  return l && typeof l.repeat === "string" ? { when: cronWords(l.repeat), enabled: l.enabled !== false } : null;
}

function groupOf(allItems: readonly WorkListItem[], init: WorkListItem | null, rows: TableRow[], title: string, id: string, key: string): TableRow {
  const features = rows.filter((r) => r.kind === DELIVERABLE_ROW);
  const shipped = features.filter((r) => isDoneStage(r.stage) || r.graduated || r.archived).length;
  // Judged on ALL its features, graduated ones included (the list hides them unless the toggle is on).
  const graduate = init
    ? graduateState(
        { kind: init.kind, stage: init.stage, graduated: isGraduated(init), archived: isArchived(init), container: init.container, standing: init.standing },
        allItems
          .filter((it) => it.partOf === init.id)
          .map((it) => ({ stage: it.stage, kind: it.kind, graduated: isGraduated(it), archived: it.archived === true })),
      )
    : NO_GRADUATE;
  return {
    id,
    key,
    kind: ROW_OF_ROLE.container,
    workKind: init?.kind ?? kindOfRole("container"),
    depth: 0,
    title,
    stage: init?.stage ?? "",
    stageLabel: init ? stageLabel(init.stage, init.kind, { graduated: isGraduated(init), archived: init.archived === true }) : "",
    assignee: init?.assignee ?? "",
    assignable: false,
    created: init?.created ?? "",
    progress: features.length > 0 ? { shipped, total: features.length, label: `${shipped}/${features.length} shipped` } : null,
    dependsOn: [],
    notes: [],
    self: null,
    graduated: init ? isGraduated(init) : false,
    archived: init ? isArchived(init) : false,
    graduate,
    loop: null,
    loopsGroup: init && init.title === LOOPS_TITLE ? { count: rows.length } : null,
    children: rows,
    autoExpand: false,
  };
}

const countRows = (rows: readonly TableRow[]): number => rows.reduce((n, r) => n + 1 + countRows(r.children), 0);

/** A row matches on its title, id or stage (the label and the raw stage). The synthetic Inbox group never does. */
const matches = (r: TableRow, query: string): boolean => r.key !== NO_INITIATIVE_KEY && fuzzyScore(query, r.title, r.id, r.stageLabel, r.stage) !== null;

/**
 * Keep the rows that match plus their ancestors; an ancestor of a match opens by itself. A matching row whose
 * descendants don't match keeps all its children (collapsed): hiding them would make "expand" a lie.
 */
function prune(row: TableRow, query: string): TableRow | null {
  const keptKids = row.children.map((c) => prune(c, query)).filter((c): c is TableRow => c !== null);
  const self = matches(row, query);
  if (keptKids.length > 0) return { ...row, children: keptKids, autoExpand: true };
  return self ? row : null;
}

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/** The column's value on a row, compared ascending (before `dir`); "" / null sort after real values. */
function compareBy(col: WorkSortCol, a: TableRow, b: TableRow): number {
  switch (col) {
    case "name":
      return collator.compare(a.title, b.title);
    case "stage":
      // The Status column holds the stage and the progress: stage first, then the less-done first.
      return rankOf(a) - rankOf(b) || ratio(a) - ratio(b);
    case "created":
      return (a.created || "9999").localeCompare(b.created || "9999");
  }
}

/** A group ranks by its most active row (its own stage when it has none). */
const rankOf = (r: TableRow): number => (r.kind === ROW_OF_ROLE.container && r.children.length > 0 ? Math.min(...r.children.map(rankOf)) : stageRank(r.stage));
const ratio = (r: TableRow): number => (r.progress && r.progress.total > 0 ? r.progress.shipped / r.progress.total : -1);

/**
 * Dependency layering of one sibling set: longest-path layers over the dependsOn edges among the siblings (a cycle's
 * back edge is ignored). Rows keep their incoming (sorted) order within a layer, so parallel siblings stay adjacent.
 */
function layerOrder<T extends { id: string; dependsOn: readonly string[] }>(rows: readonly T[]): T[] {
  const byId = new Map(rows.map((r) => [r.id, r] as const));
  const layer = new Map<string, number>();
  const visiting = new Set<string>();
  const layerOf = (id: string): number => {
    const known = layer.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return -1;
    visiting.add(id);
    let l = 0;
    for (const d of byId.get(id)!.dependsOn) if (byId.has(d)) l = Math.max(l, layerOf(d) + 1);
    visiting.delete(id);
    layer.set(id, l);
    return l;
  };
  return rows
    .map((r, i) => ({ r, i, l: layerOf(r.id) }))
    .sort((a, b) => a.l - b.l || a.i - b.i)
    .map((x) => x.r);
}

/** Orders the groups and, recursively, the rows within them. The Inbox group stays last; siblings are layered by dependency. */
function sortRows(rows: TableRow[], sort: WorkSort): void {
  rows.sort((a, b) => {
    const aLast = a.key === NO_INITIATIVE_KEY ? 1 : 0;
    const bLast = b.key === NO_INITIATIVE_KEY ? 1 : 0;
    if (aLast !== bLast) return aLast - bLast;
    const primary = compareBy(sort.col, a, b) * sort.dir;
    if (primary !== 0) return primary;
    // tie-breaks never flip: newest first, then name
    return (b.created || "").localeCompare(a.created || "") || collator.compare(a.title, b.title) || (a.id < b.id ? -1 : 1);
  });
  for (const r of rows) {
    sortRows(r.children, sort);
    if (r.children.length > 1) r.children = layerOrder(r.children);
  }
}
