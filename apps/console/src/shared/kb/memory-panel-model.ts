/**
 * THE THREAD MEMORY PANEL MODEL: pure reducers + view helpers over memory
 * events and the status resource. Browser-safe, no IO. The live observation
 * feed (capped, thread-scoped, destination-labelled), promote job state
 * (incl. memory_busy), Record staleness on record_written, pool summary and
 * the off/inert banner.
 */

// Must stay the first import: copies the pre-rename localStorage keys before any read.
import type { ConsolidateResponse, MemoryEventFrame, MemoryNodeObservations, MemoryPoolStatus, MemoryStatus, MemoryTree, WorkRecordResponse } from "./kb.ts";
import { isDeliverableKind } from "../work/roles.ts";
import { providersByCapability } from "@wolfpack/client/browser";
import { cellOf, type KeyMachine } from "../pack/keys-model.ts";

/** One task under a feature in the memory tree. */
interface TreeTaskRow {
  id: string;
  title: string;
  stage?: string;
  itemArchived?: boolean;
  pending: number;
  archived: number;
}
export type MemoryTreeRow =
  | {
      kind: "feature";
      id: string;
      title: string;
      stage?: string;
      itemArchived?: boolean;
      pending: number;
      archived: number;
      own: { pending: number; archived: number };
      tasks: TreeTaskRow[];
    }
  | { kind: "other"; id: string; pending: number; archived: number }
  | { kind: "den"; id: string; pending: number; archived: number };

const isCounts = (v: unknown): boolean => typeof v === "object" && v !== null && typeof (v as { pending?: unknown }).pending === "number";
function isMemoryTree(t: unknown): t is MemoryTree {
  if (typeof t !== "object" || t === null) return false;
  const { features, other, den } = t as Partial<MemoryTree>;
  return (
    Array.isArray(features) &&
    Array.isArray(other) &&
    isCounts(den) &&
    features.every((f) => typeof f === "object" && f !== null && isCounts(f.own) && Array.isArray(f.tasks))
  );
}

/** Busiest first: pending observations (work waiting to be folded), then everything archived. The tree carries no timestamps, so this stands in for newest activity. */
const busiest = <T extends { pending: number; archived: number }>(a: T, b: T): number => b.pending - a.pending || b.archived - a.archived;

/**
 * The tree response as rows: features (own + task counts summed) busiest first with their tasks nested busiest first,
 * then the unresolved work items, then the den.
 */
export function buildMemoryTreeRows(tree: MemoryTree, latest: Readonly<Record<string, string>> = {}): MemoryTreeRow[] {
  // A wolfd or test stub that answers this route with another shape renders as an empty tree, never a crash.
  if (!isMemoryTree(tree)) return [];
  // Newest stamp first; rows without a stamp follow, busiest first.
  const byStamp =
    <T extends { id: string; pending: number; archived: number }>(stamp: (x: T) => string) =>
    (a: T, b: T): number => {
      const sa = stamp(a);
      const sb = stamp(b);
      if (sa !== sb) return !sa ? 1 : !sb ? -1 : sa < sb ? 1 : -1;
      return busiest(a, b);
    };
  const own = (x: { id: string }) => latest[x.id] ?? "";
  const featureStamp = (f: { id: string; tasks: { id: string }[] }) => [own(f), ...f.tasks.map(own)].reduce((m, s) => (s > m ? s : m), "");
  const stampOfFeature = new Map<string, string>();
  const features = tree.features.map(
    (f): Extract<MemoryTreeRow, { kind: "feature" }> => (
      stampOfFeature.set(f.id, featureStamp(f)),
      {
        kind: "feature",
        id: f.id,
        title: f.title,
        ...(f.stage ? { stage: f.stage } : {}),
        ...(f.itemArchived ? { itemArchived: true } : {}),
        pending: f.own.pending + f.tasks.reduce((n, t) => n + t.pending, 0),
        archived: f.own.archived + f.tasks.reduce((n, t) => n + t.archived, 0),
        own: f.own,
        tasks: [...f.tasks].sort(byStamp(own)),
      }
    ),
  );
  features.sort(byStamp((f) => stampOfFeature.get(f.id) ?? ""));
  return [
    ...features,
    ...[...tree.other].sort(byStamp(own)).map((o): MemoryTreeRow => ({ kind: "other", id: o.id, pending: o.pending, archived: o.archived })),
    { kind: "den", id: "den", pending: tree.den.pending, archived: tree.den.archived ?? 0 },
  ];
}

export const FEED_CAP = 100;
export const MEMORY_PANEL_OPEN_KEY = "wolfpack.memory-panel.open.v1";
export const MEMORY_PANEL_VIEW_KEY = "wolfpack.memory-panel.view.v1";
export const MEMORY_PANEL_SECTION_KEY = "memory-panel-section";

/** Which section the panel shows under the Pool block. */
export type PanelSection = "observations" | "topics";

/** SSR-safe: only "topics" is kept; anything else (incl. no stored value) is Observations. */
export function parseSection(raw: string | null | undefined): PanelSection {
  return raw === "topics" ? "topics" : "observations";
}
export const serializeSection = (section: PanelSection): string => section;

const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

type Target = { kind?: string; topicId?: string; workId?: string; featureId?: string };
const targetOf = (e: MemoryEventFrame): Target | undefined => {
  const t = (e as Record<string, unknown>).target;
  return typeof t === "object" && t !== null ? (t as Target) : undefined;
};

// ─── Persisted open state ────────────────────────────────────────────────────

/** Parse the stored collapse flag; anything but an explicit "0"/"false" means open. */
export function parseOpen(raw: string | null | undefined): boolean {
  return !(raw === "0" || raw === "false");
}
export const serializeOpen = (open: boolean): string => (open ? "1" : "0");

// ─── Persisted item / feed view ────────────────────────────────────────

export type PanelView = "item" | "feed";

/** SSR-safe: "feed" is kept; anything else (incl. no stored value and the retired "graph" view) is the item view. */
export function parseView(raw: string | null | undefined): PanelView {
  return raw === "feed" ? "feed" : "item";
}
export const serializeView = (view: PanelView): string => view;

// ─── Bind this thread to the shown task ───────────────────────────────────────

/**
 * Whether the viewer offers "Bind this thread to this task" for the item it shows: never for the thread's bound item, a
 * feature (a workspace), an archived item or a container, and not without the thread's slug (the bind route's key).
 * A graduated item or one held by another conversation is only known to the bind route; its refusal is shown.
 */
export function bindOffered(
  item: Pick<WorkRecordResponse, "id" | "kind" | "archived" | "container"> | null,
  boundId: string | null,
  hasSlug: boolean,
): boolean {
  return hasSlug && !!item && item.id !== boundId && !isDeliverableKind(item.kind) && !item.archived && !item.container;
}

// ─── Banner (memory off / inert) ─────────────────────────────────────────────

export interface MemoryBanner {
  title: string;
  text: string;
  howTo: string;
}

/** The state banner: only off/inert are explained; live and sandbox show none. */
export function bannerOf(status: Pick<MemoryStatus, "state">): MemoryBanner | null {
  if (status.state !== "off" && status.state !== "inert") return null;
  const edit = status.state === "inert" ? "set memory.live: true" : "add memory to extensions, set memory.live: true, remove any memory.enabled: false";
  return {
    title: "Memory is off",
    text: "This wolf does not save what it learns.",
    howTo: `To turn it on, ${edit} in the wolf's settings file (wolf.yaml), then restart the wolf. The console cannot change this yet.`,
  };
}

/** Consolidate/promote only make sense when memory runs. */
const memoryActive = (status: Pick<MemoryStatus, "state"> | null): boolean => status !== null && (status.state === "live" || status.state === "sandbox");

// ─── Pool ────────────────────────────────────────────────────────────────────

export interface PoolSummary {
  count: number;
  tokens: number;
  consolidateAtTokens: number;
  /** tokens / consolidateAtTokens, clamped 0..1 (0 when the threshold is 0). */
  fill: number;
  /** "8.6k of 40k · consolidates when full" */
  tokensText: string;
  /** "22 observations" */
  observationsText: string;
  trigger: MemoryPoolStatus["trigger"];
  /** The effective trigger: "hybrid: at 20,000 tokens or every 4h" / "manual: only on Promote". */
  triggerText: string;
}

export function triggerText(pool: Pick<MemoryPoolStatus, "trigger" | "consolidateAtTokens" | "interval">): string {
  const at = `at ${pool.consolidateAtTokens.toLocaleString("en-US")} tokens`;
  const every = `every ${pool.interval ?? "4h"}`;
  switch (pool.trigger) {
    case "manual":
      return "manual: only on Promote";
    case "threshold":
      return `threshold: ${at}`;
    case "timer":
      return `timer: ${every}`;
    default:
      return `hybrid: ${at} or ${every}`;
  }
}

/** 8600 -> "8.6k", 40000 -> "40k", 850 -> "850". */
function compactTokens(n: number): string {
  if (n < 1000) return String(n);
  return `${Number((n / 1000).toFixed(1))}k`;
}

export function poolSummary(pool: MemoryPoolStatus | null): PoolSummary | null {
  if (!pool) return null;
  const at = pool.consolidateAtTokens;
  const ratio = (n: number) => (at > 0 ? Math.min(1, Math.max(0, n / at)) : 0);
  return {
    count: pool.count,
    tokens: pool.tokens,
    consolidateAtTokens: at,
    fill: ratio(pool.tokens),
    trigger: pool.trigger,
    triggerText: triggerText(pool),
    tokensText: `${compactTokens(pool.tokens)} of ${compactTokens(at)} · consolidates when full`,
    observationsText: `${pool.count} ${pool.count === 1 ? "observation" : "observations"}`,
  };
}

// ─── Observation feed ────────────────────────────────────────────────────────

export interface FeedItem {
  key: string;
  timestamp: string;
  count: number;
  summary: string;
  /** Where the observation is headed, human readable. */
  destination: string;
  target: { kind: "den" | "session" | "work"; id?: string };
}

/** The destination label: "den topic <id>", "session topic <id>", "Record of <item>" (or the pool when no topic is known yet). */
export function destinationLabel(t: Target | undefined, workTitles: Readonly<Record<string, string>> = {}): string {
  if (!t) return "pool";
  if (t.kind === "work" && t.workId) return `Record of ${workTitles[t.workId] ?? t.workId}`;
  if (t.kind === "den") return t.topicId ? `den topic ${t.topicId}` : "den pool";
  if (t.kind === "session") return t.topicId ? `session topic ${t.topicId}` : "session pool";
  return "pool";
}

/**
 * True when the event came out of this thread. Only events from the wolf's HOME conversation carry a
 * threadId; pool-level events (consolidate, promote) and other conversations' events have none and are not the thread's.
 */
const eventInThread = (e: MemoryEventFrame, threadId: string): boolean => str((e as Record<string, unknown>).threadId) === threadId;

/** An observation_captured event of this thread → a feed item (caller supplies the unique key); anything else → null. */
export function feedItemOf(e: MemoryEventFrame, threadId: string, key: string, workTitles?: Readonly<Record<string, string>>): FeedItem | null {
  if (e.type !== "observation_captured" || !eventInThread(e, threadId)) return null;
  const o = e as Record<string, unknown>;
  const t = targetOf(e);
  const kind = t?.kind === "work" || t?.kind === "session" ? t.kind : "den";
  const id = kind === "work" ? t?.workId : t?.topicId;
  return {
    key,
    timestamp: str(o.timestamp) ?? "",
    count: num(o.count) ?? 1,
    summary: str(o.summary) ?? "",
    destination: destinationLabel(t, workTitles),
    target: id ? { kind, id } : { kind },
  };
}

/** Newest first, capped. */
export function pushFeed(feed: readonly FeedItem[], item: FeedItem, cap = FEED_CAP): FeedItem[] {
  return [item, ...feed].slice(0, cap);
}

// ─── Promote job state ───────────────────────────────────────────────────────

export type PromoteState =
  | { phase: "idle" }
  | { phase: "starting" }
  | { phase: "running"; jobId: string }
  | { phase: "finished"; jobId: string; consolidated: number; contributions: number; pending: number }
  | { phase: "failed"; jobId: string; message: string };

export const PROMOTE_IDLE: PromoteState = { phase: "idle" };

/** Fold a promote_* event into the state (other events: unchanged). */
export function applyPromoteEvent(s: PromoteState, e: MemoryEventFrame): PromoteState {
  const o = e as Record<string, unknown>;
  const jobId = str(o.jobId);
  if (!jobId) return s;
  switch (e.type) {
    case "promote_started":
      return { phase: "running", jobId };
    case "promote_finished":
      return { phase: "finished", jobId, consolidated: num(o.consolidated) ?? 0, contributions: num(o.contributions) ?? 0, pending: num(o.pending) ?? 0 };
    case "promote_failed":
      return { phase: "failed", jobId, message: str(o.message) ?? "promote failed" };
    default:
      return s;
  }
}

/**
 * Fold the wolfd status into the local promote state: a job wolfd says is running shows as running (a page that
 * mounted mid-run, no click needed); a running job that wolfd now reports as last promote shows its result.
 */
export function reconcilePromote(s: PromoteState, status: Pick<MemoryStatus, "promoting" | "lastPromote">): PromoteState {
  if (status.promoting) return s.phase === "running" && s.jobId === status.promoting.jobId ? s : { phase: "running", jobId: status.promoting.jobId };
  const last = status.lastPromote;
  if (s.phase === "running" && last && last.jobId === s.jobId) {
    return last.result === "finished"
      ? { phase: "finished", jobId: last.jobId, consolidated: last.consolidated ?? 0, contributions: last.contributions ?? 0, pending: 0 }
      : { phase: "failed", jobId: last.jobId, message: last.message ?? "promote failed" };
  }
  return s;
}

/** The POST /promote answer → state ("already_running" adopts the job in flight). */
export function promoteStartedState(r: { jobId: string }): PromoteState {
  return { phase: "running", jobId: r.jobId };
}

/** Apply the POST /promote answer only while still "starting": a promote_* event that raced ahead wins. */
export function settlePromotePost(s: PromoteState, next: PromoteState): PromoteState {
  return s.phase === "starting" ? next : s;
}

export const promoteBusy = (s: PromoteState): boolean => s.phase === "starting" || s.phase === "running";

export function promoteLine(s: PromoteState): string | null {
  switch (s.phase) {
    case "starting":
      return "Starting promote…";
    case "running":
      return "Promote running…";
    case "finished":
      return `Promote done: ${s.contributions} topic${s.contributions === 1 ? "" : "s"} sent${s.pending ? `, ${s.pending} queued` : ""}`;
    case "failed":
      return `Promote failed: ${s.message}`;
    default:
      return null;
  }
}

// ─── Consolidate job state ───────────────────────────────────────────────────

export type ConsolidateState =
  | { phase: "idle" }
  | { phase: "starting" }
  | { phase: "running"; jobId: string }
  | { phase: "finished"; jobId: string; message: string }
  | { phase: "failed"; jobId: string; message: string };

export const CONSOLIDATE_IDLE: ConsolidateState = { phase: "idle" };

export const consolidateBusy = (s: ConsolidateState): boolean => s.phase === "starting" || s.phase === "running";

/** While a consolidation runs the panel re-reads the status this often, so a lost event or a restarted wolfd cannot leave it stuck. */
export const CONSOLIDATE_POLL_MS = 5000;

/** Poll the status only while the client believes a job is running (idle, finished and failed stop it). */
export const consolidatePolling = (s: ConsolidateState): boolean => s.phase === "running";

/** Fold a consolidate_* event into the state (other events: unchanged). */
export function applyConsolidateEvent(s: ConsolidateState, e: MemoryEventFrame): ConsolidateState {
  const o = e as Record<string, unknown>;
  const jobId = str(o.jobId);
  if (!jobId) return s;
  if (e.type === "consolidate_started") return { phase: "running", jobId };
  if (e.type !== "consolidate_finished") return s;
  const error = str(o.error);
  if (error) return { phase: "failed", jobId, message: error };
  const r = o.result as ConsolidateResponse | undefined;
  return { phase: "finished", jobId, message: r ? consolidateMessage(r) : "Consolidated" };
}

/** Fold the wolfd status in: a running job shows as running (mounted mid-run); a running job wolfd now reports as last shows its result. */
export function reconcileConsolidate(s: ConsolidateState, status: Pick<MemoryStatus, "consolidating" | "lastConsolidate">): ConsolidateState {
  if (status.consolidating)
    return s.phase === "running" && s.jobId === status.consolidating.jobId ? s : { phase: "running", jobId: status.consolidating.jobId };
  const last = status.lastConsolidate;
  if (s.phase === "running" && last && last.jobId === s.jobId) {
    return last.result === "finished"
      ? { phase: "finished", jobId: last.jobId, message: last.counts ? consolidateMessage(last.counts) : "Consolidated" }
      : { phase: "failed", jobId: last.jobId, message: last.message ?? "consolidation failed" };
  }
  // Running here but wolfd reports no job and no result for it: wolfd restarted mid-run, the job is gone.
  if (s.phase === "running") return CONSOLIDATE_IDLE;
  return s;
}

/** The POST /consolidate answer: a new wolfd returns a job (202), an old one the counts (200). */
export function consolidateAnswerState(r: { jobId: string } | ConsolidateResponse): ConsolidateState {
  return "jobId" in r ? { phase: "running", jobId: r.jobId } : { phase: "finished", jobId: "", message: consolidateMessage(r) };
}

/** Apply the POST answer only while still "starting": a consolidate_* event that raced ahead wins. */
export function settleConsolidatePost(s: ConsolidateState, next: ConsolidateState): ConsolidateState {
  return s.phase === "starting" ? next : s;
}

/** The line under the buttons for a consolidation (null: nothing to say). */
export function consolidateLine(s: ConsolidateState): string | null {
  switch (s.phase) {
    case "starting":
    case "running":
      return "Consolidating…";
    case "finished":
      return s.message;
    case "failed":
      return `Consolidate failed: ${s.message}`;
    default:
      return null;
  }
}

const MEMORY_NEEDS_KEY_NOTE = "Add a key in Pack → Keys to use memory";

/**
 * Consolidate and Promote are hidden only when the keys response says chat needs a key on every listed machine.
 * A failed, aborted or empty response (null / { error }) never hides them: a network error must not block the buttons.
 */
export function memoryActionsFor(
  keys: { machines?: readonly KeyMachine[]; error?: string } | null | undefined,
  opts?: { machine?: string },
): { hidden: true; note: string } | { hidden: false } {
  const all = keys?.machines ?? [];
  const machines = opts?.machine ? all.filter((m) => m.machine === opts.machine) : all;
  if (machines.length === 0) return { hidden: false };
  const slots = providersByCapability("chat").flatMap((p) => p.slots.map((s) => s.id));
  const needsKey = (m: KeyMachine) => slots.every((slot) => cellOf(m, slot, true, "chat").missing);
  return machines.every(needsKey) ? { hidden: true, note: MEMORY_NEEDS_KEY_NOTE } : { hidden: false };
}

/** Why the action buttons are disabled right now (null = enabled). `memory_busy` = a promote is running. */
export function actionBlock(args: {
  status: MemoryStatus | null;
  promote: PromoteState;
  consolidating: boolean;
}): "memory_busy" | "inactive" | "consolidating" | null {
  if (!memoryActive(args.status)) return "inactive";
  if (promoteBusy(args.promote)) return "memory_busy";
  if (args.consolidating) return "consolidating";
  return null;
}

export const BUSY_TEXT = "A promote is running; try Consolidate when it finishes.";

// ─── Record ──────────────────────────────────────────────────────────────────

/** True when a record_written targets one of the work ids whose Record the panel shows. */
export function recordStale(e: MemoryEventFrame, shown: readonly (string | null | undefined)[]): boolean {
  if (e.type !== "record_written") return false;
  const t = targetOf(e);
  if (t?.kind !== "work") return false;
  const ids = new Set(shown.filter((x): x is string => !!x));
  return (!!t.workId && ids.has(t.workId)) || (!!t.featureId && ids.has(t.featureId));
}

/** Own Record empty + partOf set → the parent's Record should be fetched (returns its id). */
export const parentToFetch = (own: Pick<WorkRecordResponse, "record" | "partOf">): string | null =>
  own.record.trim() === "" && own.partOf ? own.partOf : null;

export interface RecordView {
  /** The item the shown Record belongs to. */
  workId: string;
  title: string;
  record: string;
  /** Set when the Record is the parent's (label "from <title>"). */
  inheritedFrom: { id: string; title: string } | null;
}

export function recordView(own: WorkRecordResponse, parent: WorkRecordResponse | null): RecordView {
  if (own.record.trim() === "" && parent) {
    return { workId: parent.id, title: parent.title, record: parent.record, inheritedFrom: { id: parent.id, title: parent.title } };
  }
  return { workId: own.id, title: own.title, record: own.record, inheritedFrom: null };
}

// ─── Refetch planning ────────────────────────────────────────────────────────

/** What an event makes stale: status (pool/topics/promote result) and/or the shown Record. */
export function refreshPlan(e: MemoryEventFrame, shown: readonly (string | null | undefined)[]): { status: boolean; record: boolean } {
  const status =
    e.type === "observation_captured" ||
    e.type === "topic_consolidated" ||
    e.type === "topic_archived" ||
    e.type === "promote_finished" ||
    e.type === "promote_failed" ||
    e.type === "consolidate_finished";
  return { status, record: recordStale(e, shown) };
}

// ─── Latest-wins guard ───────────────────────────────────────────────────────

/** Async refetch guard: only the response of the most recently started request may be applied. */
export function latestOnly(): { start(): number; isCurrent(token: number): boolean } {
  let n = 0;
  return { start: () => ++n, isCurrent: (t) => t === n };
}

/** Should a window-focus refetch run? Visible document, and at most once per `minMs` (default 5s). */
export function focusRefetchDue(visible: boolean, now: number, last: number, minMs = 5000): boolean {
  return visible && now - last >= minMs;
}

// ─── Observation pool, grouped ─────────────────────────────────────────────────

/** The group of general observations (no work item). */
export const DEN_GROUP = "den";

/** A pool observation as the console reads it (`GET .../memory/observations`). */
export interface PoolObservation {
  id: string;
  timestamp: string;
  recordedAt?: string;
  content: string;
  tokenCount: number;
  work?: string;
  feature?: string;
  /** Pending because the Work API is unavailable, the write was refused, or the model failed (consolidation never sends tagged observations to the den). */
  blocked?: BlockedCause;
  /** The feature or work item whose pending entry blocks it. */
  blockedKey?: string;
  /** Cause forbidden: the wolf the blocking item is assigned to. */
  assignee?: string;
  /** The hub's message when blocked is "forbidden". */
  blockedMessage?: string;
}

type BlockedCause = "work-api-unavailable" | "consolidation-failed" | "forbidden";

/** One row of the grouped list: the den, or a work item (id = its key). */
export interface ObservationGroup {
  key: string;
  kind: "den" | "work";
  count: number;
  /** Some of the group's observations are blocked, for this cause. */
  blocked?: BlockedCause;
  /** How many of them. */
  blockedCount?: number;
  /** The key that blocks them (the feature, when it is not the group's own key). */
  blockedKey?: string;
  assignee?: string;
  /** The hub's message when the cause is forbidden. */
  blockedMessage?: string;
  /** Sort stamp of the group's newest observation. */
  latest: string;
}

const stampOf = (o: PoolObservation): string => o.recordedAt ?? o.timestamp;

/** Which group an observation belongs to: its `work` tag, else its `feature` tag (tagged only with the feature), else the den. */
export const groupKeyOf = (o: Pick<PoolObservation, "work" | "feature">): string => o.work || o.feature || DEN_GROUP;

/** Newest first (the server's order is kept for ties). */
function newestFirst<T extends PoolObservation>(obs: readonly T[]): T[] {
  return obs
    .map((o, i) => [o, i] as const)
    .sort(([a, i], [b, j]) => stampOf(b).localeCompare(stampOf(a)) || i - j)
    .map(([o]) => o);
}

/** Add `incoming` to `current` without repeating an id (a later copy replaces the earlier one); newest first. */
export function mergeObservations<T extends PoolObservation>(current: readonly T[], incoming: readonly T[]): T[] {
  const byId = new Map<string, T>();
  for (const o of current) byId.set(o.id, o);
  for (const o of incoming) byId.set(o.id, o);
  return newestFirst([...byId.values()]);
}

/** The den first (when it has observations), then work items by their newest observation. */
export function groupObservations(obs: readonly PoolObservation[]): ObservationGroup[] {
  const groups = new Map<string, ObservationGroup>();
  for (const o of obs) {
    const key = groupKeyOf(o);
    const g = groups.get(key);
    const g2 = g ?? { key, kind: key === DEN_GROUP ? ("den" as const) : ("work" as const), count: 0, latest: stampOf(o) };
    if (!g) groups.set(key, g2);
    g2.count++;
    if (stampOf(o) > g2.latest) g2.latest = stampOf(o);
    if (o.blocked) {
      g2.blocked = o.blocked;
      g2.blockedCount = (g2.blockedCount ?? 0) + 1;
      if (o.blockedKey) g2.blockedKey = o.blockedKey;
      if (o.assignee) g2.assignee = o.assignee;
      if (o.blockedMessage) g2.blockedMessage = o.blockedMessage;
    }
  }
  const rows = [...groups.values()];
  const den = rows.filter((g) => g.kind === "den");
  return [...den, ...rows.filter((g) => g.kind === "work").sort((a, b) => b.latest.localeCompare(a.latest) || a.key.localeCompare(b.key))];
}

/** One group's observations, newest first. */
export const observationsInGroup = (obs: readonly PoolObservation[], key: string): PoolObservation[] => newestFirst(obs.filter((o) => groupKeyOf(o) === key));

/** The note a blocked group shows. */
const BLOCKED_LABEL = "waiting for Work API";
const BLOCKED_LABELS = {
  "work-api-unavailable": BLOCKED_LABEL,
  "consolidation-failed": "consolidation failed, retrying",
  forbidden: "refused by the hub",
} as const;

/** The one section-level line when the observations response is blocked on the Work API (individual groups are not labelled from it). */
export function workApiWarning(blocked: "work-api-unavailable" | undefined | null): string | null {
  return blocked === "work-api-unavailable" ? "Work API not reachable right now; notes are kept and will be written when it is back" : null;
}

/** What a blocked group shows: the cause, and the feature's Record when that (not the group's own item) is what blocks it. */
export function blockedLabel(
  g: Pick<ObservationGroup, "key" | "blocked" | "blockedKey" | "assignee" | "blockedMessage">,
  info: Readonly<Record<string, GroupInfo | undefined>>,
): string {
  if (!g.blocked) return "";
  const cause =
    g.blocked === "forbidden" && g.blockedMessage
      ? `${BLOCKED_LABELS.forbidden}: ${g.blockedMessage}`
      : g.blocked === "forbidden" && g.assignee
        ? `${BLOCKED_LABELS.forbidden}: assigned to ${g.assignee}`
        : BLOCKED_LABELS[g.blocked];
  const via = g.blockedKey && g.blockedKey !== g.key ? ` \u00b7 waiting on ${info[g.blockedKey]?.title || g.blockedKey}'s Record` : "";
  return cause + via;
}

/** The line after a manual Consolidate: counts, Records written, what is still pending, and when a backing-off group is retried. */
export function consolidateMessage(
  r: Pick<ConsolidateResponse, "observationsProcessed" | "topicsCreated" | "topicsMerged" | "recordsWritten" | "observationsPending" | "retryAt">,
): string {
  let m = `Consolidated ${r.observationsProcessed} observations \u2192 ${r.topicsCreated} new, ${r.topicsMerged} merged topics`;
  if (r.recordsWritten) m += `, ${r.recordsWritten} Record${r.recordsWritten === 1 ? "" : "s"} written`;
  if (r.observationsPending) {
    m += `, ${r.observationsPending} still pending`;
    if (r.retryAt) m += `, retrying at ${new Date(r.retryAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
  }
  return m;
}

/** Pending observations older than this, or more than PENDING_WARN_COUNT of them, raise a warning in the panel. */
const PENDING_WARN_AGE_MS = 24 * 3_600_000;
const PENDING_WARN_COUNT = 50;
export interface PoolPending {
  count: number;
  oldestAgeMs?: number;
}
export function pendingWarning(p: PoolPending | undefined | null): string | null {
  if (!p || p.count === 0) return null;
  if ((p.oldestAgeMs ?? 0) >= PENDING_WARN_AGE_MS)
    return `${p.count} observation(s) are waiting to be folded into a Record; the oldest has waited over ${Math.floor((p.oldestAgeMs ?? 0) / 3_600_000)} h`;
  if (p.count > PENDING_WARN_COUNT) return `${p.count} observations are waiting to be folded into a Record`;
  return null;
}

/** What the list shows for a work item: its title and stage, or just the id when the lookup failed. */
export interface GroupInfo {
  title: string;
  stage?: string;
  /** The archived flag (only when true). */
  archived?: boolean;
  /** The feature this item is part of (its id). */
  partOf?: string;
}
export const groupLabel = (key: string, info: Readonly<Record<string, GroupInfo | undefined>>): string => (key === DEN_GROUP ? "Den" : info[key]?.title || key);

/** One top-level row of the tree: a feature header with its tasks beneath, or a plain group (`header` false). */
export interface GroupNode {
  /** The feature id (header) or the group's own key. */
  key: string;
  header: boolean;
  /** Pending observations of the node and its tasks. */
  total: number;
  /** Observations bound directly to this key (undefined for a header built only from its tasks). */
  own?: ObservationGroup;
  children: ObservationGroup[];
}

/**
 * Nest work groups under their feature (one level). A feature with live tasks gets a header even without
 * observations of its own. Items without a known parent stay top-level. Rows keep the order of first appearance;
 * the den is not a work group and is left to the caller.
 */
export function nestGroups(groups: readonly ObservationGroup[], info: Readonly<Record<string, GroupInfo | undefined>>): GroupNode[] {
  const nodes = new Map<string, GroupNode>();
  const node = (key: string): GroupNode => {
    let n = nodes.get(key);
    if (!n) nodes.set(key, (n = { key, header: false, total: 0, children: [] }));
    return n;
  };
  for (const g of groups) {
    const p = info[g.key]?.partOf;
    const parent = p && p !== g.key && info[p] ? p : undefined;
    if (parent) {
      const n = node(parent);
      n.children.push(g);
      n.total += g.count;
    } else {
      const n = node(g.key);
      n.own = g;
      n.total += g.count;
    }
  }
  for (const n of nodes.values()) if (n.children.length) n.header = true;
  return [...nodes.values()];
}
