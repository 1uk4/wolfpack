// Types and pure state of the Work system: filters, the initiative > feature > task tree, stage helpers and the graduation reading.
// The tree is a port of the old console's work-table (wolfpack-written): grouping, progress, dependency layers and the stage order are kept;
// the fuzzy matching is replaced by a plain substring match, and the graduate button rules live in `graduateHint`.
import { DEFAULT_STAGE_PHASES, DEFAULT_WORKSPACE_SHAPE, isComplete, isDone, phaseOfStage, roleOfKind, type Phase } from "@wolfpack/work";
import type { GraduationView, WorkRow } from "../../../shared/sdk";
import type { Tone } from "../../../shared/ui/types";

export type { WorkRow };

const SHAPE = DEFAULT_WORKSPACE_SHAPE;

/** The stages an owner can move an item to (the default shape's order). */
export const STAGES: readonly string[] = SHAPE.stages.map((s) => s.name);
export const KINDS: readonly string[] = SHAPE.kinds.map((k) => k.name);

export const isContainerKind = (kind: string): boolean => roleOfKind(SHAPE, kind) === "container";
export const isDeliverableKind = (kind: string): boolean => roleOfKind(SHAPE, kind) === "deliverable";
export const isUnitKind = (kind: string): boolean => roleOfKind(SHAPE, kind) === "unit";
export const isDoneStage = (stage: string): boolean => isDone(stage, DEFAULT_STAGE_PHASES);
export const isCompleteStage = (stage: string): boolean => isComplete(stage, DEFAULT_STAGE_PHASES);
const phaseOf = (stage: string): Phase | undefined => phaseOfStage(SHAPE, stage);

const PHASE_RANK: readonly Phase[] = ["active", "done", "ready", "open", "waiting", "closed"];
/** Sort rank: active work first, then done, then the pipeline's front, then waiting and closed. An unknown stage ranks last. */
export function stageRank(stage: string): number {
  const phase = phaseOf(stage);
  if (!phase) return 1000;
  const index = STAGES.indexOf(stage);
  const within = index === -1 ? STAGES.length : phase === "ready" || phase === "open" ? STAGES.length - index : index;
  return PHASE_RANK.indexOf(phase) * 100 + within;
}

export function stageLabel(stage: string, kind?: string, state?: { graduated?: boolean; archived?: boolean }): string {
  if (state?.graduated) return "graduated";
  if (state?.archived) return "archived";
  const text = stage.replace(/_/g, " ");
  return isDoneStage(stage) && kind !== undefined && isDeliverableKind(kind) ? `${text} · ready to graduate` : text;
}

export function stageTone(stage: string): Tone {
  const p = phaseOf(stage);
  return p === "active" ? "warn" : p === "done" ? "ok" : "idle";
}

/** Archived and graduated items are out of the live board. */
export const isRetired = (it: Pick<WorkRow, "archived" | "graduated">): boolean => it.archived === true || it.graduated !== undefined;

/** The item fields the hub's schema passes through without naming, read once and typed. */
export interface ItemFields {
  successCriteria: string | null;
  dependsOn: string[];
  archived: boolean;
  graduated?: string;
  container: boolean;
}
export function itemFields(item: object): ItemFields {
  const x = item as Record<string, unknown>;
  return {
    successCriteria: typeof x.successCriteria === "string" && x.successCriteria ? x.successCriteria : null,
    dependsOn: Array.isArray(x.dependsOn) ? x.dependsOn.filter((d): d is string => typeof d === "string") : [],
    archived: x.archived === true,
    graduated: typeof x.graduated === "string" ? x.graduated : undefined,
    container: x.container === true,
  };
}

// ---------------------------------------------------------------- the address

export type Tab = "list" | "approvals";
/** `?tab=approvals` shows the pending requests; anything else is the list. */
export const tabOf = (q: URLSearchParams): Tab => (q.get("tab") === "approvals" ? "approvals" : "list");

// ---------------------------------------------------------------- filters

export interface WorkFilters {
  kind: string;
  stage: string;
  assignee: string;
  /** Hide items that need no more work (shipped, live, cancelled). */
  openOnly: boolean;
  /** Also load graduated and archived items. */
  showRetired: boolean;
  query: string;
}
export const NO_FILTERS: WorkFilters = { kind: "", stage: "", assignee: "", openOnly: false, showRetired: false, query: "" };

/** How many filters are set (the phone "Filters" button shows it). The search box is not counted: it stays visible. */
export function activeFilters(f: WorkFilters): number {
  return (f.kind ? 1 : 0) + (f.stage ? 1 : 0) + (f.assignee ? 1 : 0) + (f.openOnly ? 1 : 0) + (f.showRetired ? 1 : 0);
}

// ---------------------------------------------------------------- the tree

export interface TreeRow {
  item: WorkRow;
  /** 0 initiative (or the Inbox group), 1 feature or loose item, 2 task. */
  depth: 0 | 1 | 2;
  /** "3/5 shipped" for a feature or an initiative, else null. */
  progress: string | null;
  /** Dependencies that are not complete (the row is blocked). */
  blockedBy: string[];
  children: TreeRow[];
}

export interface WorkTree {
  groups: TreeRow[];
  /** Rows that survived the filters (groups not counted). */
  count: number;
}

export const INBOX_ID = "";
const inboxItem = (workspace: string): WorkRow => ({ id: INBOX_ID, title: "Inbox", kind: "initiative", stage: "", domain: workspace, dependsOn: [] });

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

function layerOrder(rows: TreeRow[]): TreeRow[] {
  const byId = new Map(rows.map((r) => [r.item.id, r] as const));
  const layer = new Map<string, number>();
  const visiting = new Set<string>();
  const layerOf = (id: string): number => {
    const known = layer.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return -1;
    visiting.add(id);
    let l = 0;
    for (const d of byId.get(id)!.item.dependsOn) if (byId.has(d)) l = Math.max(l, layerOf(d) + 1);
    visiting.delete(id);
    layer.set(id, l);
    return l;
  };
  return rows
    .map((r, i) => ({ r, i, l: layerOf(r.item.id) }))
    .sort((a, b) => a.l - b.l || a.i - b.i)
    .map((x) => x.r);
}

function sortRows(rows: TreeRow[]): TreeRow[] {
  const rank = (r: TreeRow): number => (r.depth === 0 && r.children.length > 0 ? Math.min(...r.children.map(rank)) : stageRank(r.item.stage));
  rows.sort((a, b) => {
    if ((a.item.id === INBOX_ID ? 1 : 0) !== (b.item.id === INBOX_ID ? 1 : 0)) return a.item.id === INBOX_ID ? 1 : -1;
    return (
      rank(a) - rank(b) ||
      (b.item.created ?? "").localeCompare(a.item.created ?? "") ||
      collator.compare(a.item.title, b.item.title) ||
      (a.item.id < b.item.id ? -1 : 1)
    );
  });
  for (const r of rows) {
    sortRows(r.children);
    if (r.children.length > 1) r.children = layerOrder(r.children);
  }
  return rows;
}

/** Substring match on title, id, stage and assignee. */
export const matchesQuery = (it: WorkRow, query: string): boolean => {
  const q = query.trim().toLowerCase();
  return q === "" || [it.title, it.id, it.stage.replace(/_/g, " "), it.assignee ?? ""].some((s) => s.toLowerCase().includes(q));
};

const passes = (it: WorkRow, f: WorkFilters): boolean =>
  (f.kind === "" || it.kind === f.kind) &&
  (f.stage === "" || it.stage === f.stage) &&
  (f.assignee === "" || (it.assignee ?? "") === f.assignee) &&
  (!f.openOnly || !isCompleteStage(it.stage));

/**
 * The rows as initiative groups > features > tasks. Only the hub's Inbox items (see `inInbox`) go to the Inbox group; any other item outside an
 * initiative is a top-level row. A row that fails the filters stays when a descendant passes, so a match is never orphaned.
 */
export function buildTree(items: readonly WorkRow[], f: WorkFilters, workspace: string): WorkTree {
  const byId = new Map(items.map((it) => [it.id, it] as const));
  const visible = items.filter((it) => !it.container && (f.showRetired || !isRetired(it)));
  const ids = new Set(visible.map((it) => it.id));
  const blocked = (it: WorkRow): string[] =>
    it.dependsOn.filter((d) => {
      const dep = byId.get(d);
      return dep !== undefined && !isCompleteStage(dep.stage) && !isRetired(dep);
    });
  const kidsOf = new Map<string, WorkRow[]>();
  for (const it of visible) {
    if (!it.partOf || !ids.has(it.partOf)) continue;
    kidsOf.set(it.partOf, [...(kidsOf.get(it.partOf) ?? []), it]);
  }
  const rowOf = (it: WorkRow, depth: 0 | 1 | 2): TreeRow => {
    const kids = (kidsOf.get(it.id) ?? []).map((k) => rowOf(k, depth === 0 ? 1 : 2));
    const done = kids.filter((k) => isDoneStage(k.item.stage) || isRetired(k.item)).length;
    return {
      item: it,
      depth,
      progress: kids.length > 0 && !isUnitKind(it.kind) ? `${done}/${kids.length} shipped` : null,
      blockedBy: blocked(it),
      children: kids,
    };
  };
  const keep = (row: TreeRow): TreeRow | null => {
    const kids = row.children.map(keep).filter((k): k is TreeRow => k !== null);
    if (kids.length > 0 || (passes(row.item, f) && matchesQuery(row.item, f.query))) return { ...row, children: kids };
    return null;
  };
  const groups: TreeRow[] = [];
  for (const init of visible.filter((it) => isContainerKind(it.kind))) {
    const g = keep(rowOf(init, 0));
    if (g) groups.push(g);
  }
  const placed = (it: WorkRow): boolean => {
    const p = it.partOf ? byId.get(it.partOf) : undefined;
    return p !== undefined && ids.has(p.id) && (isDeliverableKind(p.kind) || isContainerKind(p.kind));
  };
  const unplaced = visible.filter((it) => !isContainerKind(it.kind) && !placed(it));
  // The Inbox is the hub's: a unit (task, issue, spike) with no parent, or a child of an old Inbox container item. A top-level feature or idea is just top level.
  const inInbox = (it: WorkRow): boolean => isUnitKind(it.kind) || (!!it.partOf && byId.get(it.partOf)?.container === true);
  for (const it of unplaced.filter((i) => !inInbox(i))) {
    const g = keep(rowOf(it, 0));
    if (g) groups.push(g);
  }
  const loose = unplaced
    .filter(inInbox)
    .map((it) => keep(rowOf(it, 1)))
    .filter((r): r is TreeRow => r !== null);
  if (loose.length > 0) groups.push({ item: inboxItem(workspace), depth: 0, progress: null, blockedBy: [], children: loose });
  sortRows(groups);
  const count = (rows: TreeRow[]): number => rows.reduce((n, r) => n + (r.item.id === INBOX_ID ? 0 : 1) + count(r.children), 0);
  return { groups, count: count(groups) };
}

/** The distinct assignees of the loaded items (the filter's options). */
export const assigneesOf = (items: readonly WorkRow[]): string[] => [...new Set(items.map((i) => i.assignee ?? "").filter(Boolean))].sort();

// ---------------------------------------------------------------- move targets

export interface MoveOption {
  to: string | null;
  label: string;
}

/** Where an item may go: a live task to another live feature, a live feature to another live initiative or none. Nothing else moves. */
export function moveOptions(items: readonly WorkRow[], id: string): MoveOption[] {
  const it = items.find((x) => x.id === id);
  if (!it || isRetired(it) || it.container) return [];
  const live = (x: WorkRow): boolean => !isRetired(x) && !x.container && x.id !== it.partOf && x.id !== id;
  if (isUnitKind(it.kind)) return items.filter((x) => isDeliverableKind(x.kind) && live(x)).map((x) => ({ to: x.id, label: x.title }));
  if (isDeliverableKind(it.kind)) {
    const out: MoveOption[] = items.filter((x) => isContainerKind(x.kind) && live(x)).map((x) => ({ to: x.id, label: x.title }));
    if (it.partOf) out.push({ to: null, label: "No initiative" });
    return out;
  }
  return [];
}

// ---------------------------------------------------------------- graduation

/** Why Graduate is not offered yet, "" when it is. The hub decides; this only explains the button. */
export function graduateHint(item: { kind: string; stage: string; archived?: boolean; graduated?: string; container?: boolean }): string {
  if (item.container) return "A holding container never graduates.";
  if (item.archived || item.graduated !== undefined) return "Already graduated or archived.";
  if (isDeliverableKind(item.kind) && !isDoneStage(item.stage)) return "Not shipped yet.";
  if (isUnitKind(item.kind) && !isCompleteStage(item.stage)) return "Not finished yet.";
  return "";
}

/** How long a stored preview stays valid, as "expires in 5 h 20 min"; "expired" once past. `undefined` when the hub sent no expiry. */
export function expiresText(expiresAt: string | undefined, now: number): string | undefined {
  if (expiresAt === undefined) return undefined;
  const ms = Date.parse(expiresAt) - now;
  if (Number.isNaN(ms)) return undefined;
  if (ms <= 0) return "expired";
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `expires in ${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `expires in ${h} h` : `expires in ${h} h ${m} min`;
}

/** The request the hub filed instead of graduating (a non-owner confirm), when the graduated state carries one. */
export function filedRequest(g: GraduationView): { requestId: string } | undefined {
  if (g.state !== "graduated") return undefined;
  const r = g.result as { graduated: boolean; requestId?: string; status?: string };
  return !r.graduated && r.status === "filed" && r.requestId ? { requestId: r.requestId } : undefined;
}

export type GraduationState = GraduationView["state"];
