/**
 * selector — the /task workspace browser, as pure state + a key reducer.
 *
 *   left pane   workspaces: the Inbox, the Ideas folder (kind `idea` items,
 *               collapsed by default), initiatives (collapsed by default) with
 *               their features, and standalone features
 *   right pane  the open feature's tasks (task · issue · spike)
 *
 *   j/k  move within the focused pane     l/Enter  expand / open / go right
 *   h    collapse / go left               Space    bind the focused task
 *
 * Opening a feature auto-binds its first open, unblocked task only when NO
 * task is bound and the feature is already in_build — just looking at a
 * feature never changes state. The extension renders this and applies effects.
 */
import { isBindable, isComplete, roleOfWorkKind, type WorkItem } from "@wolfpack/kb/client";

export type Pane = "left" | "right";

export interface SelectorState {
  pane: Pane;
  leftIdx: number;
  rightIdx: number;
  /** Initiative ids whose features are shown. */
  expanded: string[];
  /** Feature whose tasks fill the right pane. */
  openId: string | null;
}

export interface LeftRow {
  item: WorkItem;
  depth: 0 | 1;
  /** Dependency-chain indent: shown under its first prerequisite. */
  chain: number;
  /** Prerequisites in the same list beyond the one it is shown under. */
  extra: number;
}

export interface TaskRow {
  item: WorkItem;
  chain: number;
  extra: number;
}

export type SelectorKey = "up" | "down" | "left" | "right" | "enter" | "space";

export type SelectorEffect =
  | { type: "bind"; id: string }
  | { type: "unbind" }
  | { type: "open"; id: string }; // Enter on a task (opens it for iteration)

const STAGE_RANK = ["in_build", "approved", "feasibility", "plan", "idea", "shipped", "live", "archived"];
const byStage = (a: WorkItem, b: WorkItem) => STAGE_RANK.indexOf(a.stage) - STAGE_RANK.indexOf(b.stage);

/** Id prefix of the synthetic per-domain Ideas folder (UI-only, never in the ledger). */
export const IDEAS_FOLDER_PREFIX = "ideas:";

export const isIdeasFolder = (i: WorkItem | undefined): boolean => !!i && String(i.id).startsWith(IDEAS_FOLDER_PREFIX);

/** Synthetic folder row for a domain's ideas. A container, so Inbox-style guards (no move/ship/graduate) apply. */
function ideasFolder(domain: string): WorkItem {
  return {
    id: `${IDEAS_FOLDER_PREFIX}${domain}`, kind: "feature", stage: "in_build", partOf: null, title: "Ideas",
    domain, dependsOn: [], container: true, log: [],
  } as unknown as WorkItem;
}

/** Top-level items of kind `idea` (kind, not stage `idea`) in a domain. */
const ideasOf = (live: WorkItem[], domain: string) =>
  live.filter((i) => roleOfWorkKind(i.kind) === "note" && !i.partOf && !i.container && i.domain === domain).sort(byStage);

const isWorkspace = (i: WorkItem) => roleOfWorkKind(i.kind) === "deliverable" || roleOfWorkKind(i.kind) === "container";

/**
 * Order a list by its internal dependencies and nest each item under its first
 * prerequisite in the list (keeping the incoming order otherwise). Items whose
 * prerequisites are elsewhere or done sit at the top level.
 */
export function dependencyTree(list: WorkItem[]): TaskRow[] {
  const ids = new Set(list.map((i) => i.id as string));
  const inList = (i: WorkItem) => (i.dependsOn ?? []).filter((d) => ids.has(d as string));
  const children = new Map<string, WorkItem[]>();
  const roots: WorkItem[] = [];
  for (const item of list) {
    const parent = inList(item)[0];
    if (parent) {
      const kids = children.get(parent as string) ?? [];
      kids.push(item);
      children.set(parent as string, kids);
    } else roots.push(item);
  }
  const out: TaskRow[] = [];
  const seen = new Set<string>();
  const walk = (item: WorkItem, chain: number) => {
    if (seen.has(item.id as string)) return; // guards bad data (cycles)
    seen.add(item.id as string);
    out.push({ item, chain, extra: Math.max(0, inList(item).length - 1) });
    for (const kid of children.get(item.id as string) ?? []) walk(kid, chain + 1);
  };
  for (const r of roots) walk(r, 0);
  for (const item of list) walk(item, 0); // anything left (cycle members)
  return out;
}

/** True when a dependency of `item` is not complete yet. */
export function isBlocked(item: WorkItem, all: WorkItem[]): boolean {
  const deps = item.dependsOn ?? [];
  if (deps.length === 0) return false;
  const byId = new Map(all.map((i) => [i.id as string, i]));
  return deps.some((d) => {
    const dep = byId.get(d as string);
    return !dep || !isComplete(dep);
  });
}

/** Left pane rows: each domain's Inbox then its Ideas folder (ideas when expanded),
 *  then top-level items by stage — initiatives (with their features when
 *  expanded) and standalone features. */
export function leftRows(all: WorkItem[], expanded: string[]): LeftRow[] {
  const live = all.filter((i) => i.stage !== "archived");
  const rows: LeftRow[] = [];
  const row = (item: WorkItem, depth: 0 | 1 = 0): LeftRow => ({ item, depth, chain: 0, extra: 0 });
  const inboxes = live.filter((i) => i.container);
  const domains = [...new Set([...inboxes.map((i) => i.domain as string), ...live.filter((i) => roleOfWorkKind(i.kind) === "note").map((i) => i.domain as string)])];
  for (const domain of domains) {
    for (const inbox of inboxes.filter((i) => i.domain === domain)) rows.push(row(inbox));
    const ideas = ideasOf(live, domain);
    if (ideas.length === 0) continue;
    const folder = ideasFolder(domain);
    rows.push(row(folder));
    if (expanded.includes(folder.id as string)) for (const idea of ideas) rows.push(row(idea, 1));
  }
  const tops = live.filter((i) => !i.container && !i.partOf && isWorkspace(i)).sort(byStage);
  for (const top of tops) {
    rows.push(row(top));
    if (roleOfWorkKind(top.kind) === "container" && expanded.includes(top.id as string)) {
      const features = live.filter((i) => i.partOf === top.id && roleOfWorkKind(i.kind) === "deliverable").sort(byStage);
      for (const r of dependencyTree(features)) rows.push({ ...r, depth: 1 });
    }
  }
  return rows;
}

/** Number of ideas in a folder row. */
export function ideaCount(folder: WorkItem, all: WorkItem[]): number {
  return ideasOf(all.filter((i) => i.stage !== "archived"), folder.domain as string).length;
}

/** Right pane rows with chain info: open tasks in dependency order, shipped last. */
export function rightTree(all: WorkItem[], openId: string | null): TaskRow[] {
  if (!openId) return [];
  const units = all.filter((i) => i.partOf === openId && isBindable(i) && i.stage !== "archived");
  const shipped = units.filter(isComplete).map((item) => ({ item, chain: 0, extra: 0 }));
  return [...dependencyTree(units.filter((i) => !isComplete(i)).sort(byStage)), ...shipped];
}

/** Right pane items, in the same order as rightTree. */
export function rightRows(all: WorkItem[], openId: string | null): WorkItem[] {
  return rightTree(all, openId).map((r) => r.item);
}

/** For a focused item: its direct prerequisites (▲) and direct dependents (▼). */
export function relatedTo(focused: WorkItem | undefined, all: WorkItem[]): { prereqs: Set<string>; dependents: Set<string> } {
  const prereqs = new Set<string>((focused?.dependsOn ?? []).map(String));
  const dependents = new Set<string>(
    focused ? all.filter((i) => (i.dependsOn ?? []).includes(focused.id)).map((i) => i.id as string) : []
  );
  return { prereqs, dependents };
}

/** First open, unblocked task (fallback: first open task), or undefined. */
export function firstTask(tasks: WorkItem[], all: WorkItem[]): WorkItem | undefined {
  const open = tasks.filter((t) => !isComplete(t));
  return open.find((t) => !isBlocked(t, all)) ?? open[0];
}

/** Done/total work units under a workspace (initiatives count their features' tasks). */
export function progress(ws: WorkItem, all: WorkItem[]): { done: number; total: number } {
  const featureIds =
    roleOfWorkKind(ws.kind) === "container"
      ? new Set(all.filter((i) => i.partOf === ws.id).map((i) => i.id as string))
      : new Set([ws.id as string]);
  const units = all.filter((i) => i.partOf && featureIds.has(i.partOf as string) && isBindable(i));
  return { done: units.filter(isComplete).length, total: units.length };
}

/** Where to start: the bound task's feature open and focused, else the first workspace. */
export function initialState(all: WorkItem[], boundId: string | null): SelectorState {
  const bound = boundId ? all.find((i) => i.id === boundId) : undefined;
  const feature = bound?.partOf ? all.find((i) => i.id === bound.partOf) : undefined;
  const expanded = feature?.partOf ? [feature.partOf as string] : [];
  if (!bound || !feature) return { pane: "left", leftIdx: 0, rightIdx: 0, expanded, openId: null };
  const leftIdx = Math.max(0, leftRows(all, expanded).findIndex((r) => r.item.id === feature.id));
  const rightIdx = Math.max(0, rightRows(all, feature.id as string).findIndex((t) => t.id === bound.id));
  return { pane: "right", leftIdx, rightIdx, expanded, openId: feature.id as string };
}

const clamp = (n: number, len: number) => Math.max(0, Math.min(n, Math.max(0, len - 1)));

/** Apply one key. Pure: returns the next state and an optional effect to perform. */
export function reduce(
  s: SelectorState,
  key: SelectorKey,
  all: WorkItem[],
  boundId: string | null
): { state: SelectorState; effect?: SelectorEffect } {
  const left = leftRows(all, s.expanded);
  const right = rightRows(all, s.openId);

  if (s.pane === "right") {
    const task = right[s.rightIdx];
    switch (key) {
      case "up":
        return { state: { ...s, rightIdx: clamp(s.rightIdx - 1, right.length) } };
      case "down":
        return { state: { ...s, rightIdx: clamp(s.rightIdx + 1, right.length) } };
      case "left":
        return { state: { ...s, pane: "left" } };
      case "space":
        if (!task) return { state: s };
        if (task.id === boundId) return { state: s, effect: { type: "unbind" } };
        if (isComplete(task) || isBlocked(task, all)) return { state: s };
        return { state: s, effect: { type: "bind", id: task.id as string } };
      case "enter":
      case "right":
        return task && !isComplete(task) && !isBlocked(task, all)
          ? { state: s, effect: { type: "open", id: task.id as string } }
          : { state: s };
    }
  }

  const row = left[s.leftIdx];
  switch (key) {
    case "up":
      return { state: { ...s, leftIdx: clamp(s.leftIdx - 1, left.length) } };
    case "down":
      return { state: { ...s, leftIdx: clamp(s.leftIdx + 1, left.length) } };
    case "space":
      return { state: s }; // workspaces are never bound
    case "left": {
      if (!row) return { state: s };
      const initiativeId =
        roleOfWorkKind(row.item.kind) === "container" || isIdeasFolder(row.item) ? (row.item.id as string)
        : row.depth === 1 ? (roleOfWorkKind(row.item.kind) === "note" ? `${IDEAS_FOLDER_PREFIX}${row.item.domain}` : (row.item.partOf as string)) : null;
      if (!initiativeId || !s.expanded.includes(initiativeId)) return { state: s };
      const expanded = s.expanded.filter((e) => e !== initiativeId);
      const leftIdx = Math.max(0, leftRows(all, expanded).findIndex((r) => r.item.id === initiativeId));
      return { state: { ...s, expanded, leftIdx } };
    }
    case "right":
    case "enter": {
      if (!row) return { state: s };
      const id = row.item.id as string;
      if (roleOfWorkKind(row.item.kind) === "container" || isIdeasFolder(row.item)) {
        return s.expanded.includes(id)
          ? { state: { ...s, leftIdx: clamp(s.leftIdx + 1, leftRows(all, s.expanded).length) } }
          : { state: { ...s, expanded: [...s.expanded, id] } };
      }
      if (roleOfWorkKind(row.item.kind) !== "deliverable") return { state: s };
      const tasks = rightRows(all, id);
      const boundHere = tasks.findIndex((t) => t.id === boundId);
      const first = firstTask(tasks, all);
      const autoBind = !boundId && row.item.stage === "in_build" && !!first;
      const rightIdx = boundHere >= 0 ? boundHere : first ? tasks.indexOf(first) : 0;
      const state: SelectorState = { ...s, openId: id, pane: tasks.length ? "right" : "left", rightIdx };
      return autoBind ? { state, effect: { type: "bind", id: first!.id as string } } : { state };
    }
  }
}
