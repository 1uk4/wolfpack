/**
 * Memory actions: consolidate and promote as plain functions on the durable memory extension (pi's /wolf:consolidate
 * and /wolf:promote). Hosts (the wolfd interval timer, task 10's routes) look them up by den
 * (memoryActionsFor), as they do the conversation reader. Lives in the harness so the host can reach it.
 */
import type { ConsolidationResult } from "@wolfpack/memory/consolidation";
import type { ConsolidateResult } from "@wolfpack/memory";

export interface PromoteOutcome {
  /** Pool observations consolidated into session topics first (0 when the pool was empty). */
  consolidated: number;
  /** The session → den → inbox result (counts, per-topic details). */
  promoted: ConsolidateResult;
  /** Set when the promote did not run (memory is off for the provider key): the plain reason to show the owner. */
  skipped?: string;
}

export type PromoteStart =
  | { status: "started"; jobId: string; /** Settles when the job finishes; rejects if it failed. */ done: Promise<PromoteOutcome> }
  /** The single-promote guard: a promote is already running, nothing was started. */
  | { status: "already_running"; jobId: string };

export interface MemoryActions {
  /** False when the wolf has no KB roots: promote() rejects, so interval ticks only consolidate. */
  promoteEnabled: boolean;
  /** Fold the whole observation pool into session topics (not the den). Serialized with promote and auto-consolidation. */
  /** True while a promote job runs: a consolidate would queue behind it. */
  isBusy(): boolean;
  /** True while a consolidation runs or is queued on the serializer (timer, threshold, manual or promote's first step). Read by the plan route. */
  consolidating?(): boolean;
  /** Epoch ms of the extension's next interval tick; undefined/null when it runs no timer (trigger threshold or manual, or the host owns the timer). Read by the plan route. */
  nextTimerAt?(): number | null;
  /** True while an automatic (timer or threshold) consolidation runs; a manual one would queue behind it. */
  isConsolidating?(): boolean;
  /** The id of the promote job in flight, or null. */
  promotingJob?(): string | null;
  consolidate(): Promise<ConsolidationResult>;
  /** Consolidate, then move session topics to the den and on to contribution files in the inbox. Runs in the background. */
  promote(opts?: { ids?: string[] }): PromoteStart;
  /** Stamp the thread's committed-but-unstamped entries with its current focus (wolfd calls it before a focus moves; a no-op while a switch card holds the thread). */
  stampThread?(threadId: string): Promise<void>;
  /** A switch card is pending (on) or answered (off): stamping waits, so notes sent meanwhile take the focus the answer settles. Turning it on first stamps what exists with the old focus. */
  holdStamps?(threadId: string, on: boolean): Promise<void>;
  /** The thread closed: stamp and observe everything not yet observed. Idempotent: the watermark makes a repeat a no-op. */
  flushThread?(threadId: string): Promise<void>;
  /** A feature graduated: run the promote pass for the topics sourced from it. Optional; never throws into the graduation. */
  promoteForFeature?(featureId: string): Promise<void>;
  /** The hub approved a graduation: forget cached completion for the feature and its archived descendants, then promote for it. Never throws into wolfd. */
  onGraduationApproved?(featureId: string, archivedIds: string[]): Promise<void> | void;
}

// On globalThis, keyed by Symbol.for (as the event buses are): the memory extension and wolfd's server must see one
// registry even when this module is loaded twice (a source and a dist copy each get their own module scope).
const REGISTRY = Symbol.for("wolfpack.memoryActions");
function getRegistry(): Map<string, MemoryActions> {
  const g = globalThis as Record<symbol, unknown>;
  return (g[REGISTRY] ??= new Map<string, MemoryActions>()) as Map<string, MemoryActions>;
}

/** The actions of the memory extension running on this den (undefined: memory inert or not started). */
export function memoryActionsFor(wolfDen: string): MemoryActions | undefined {
  return getRegistry().get(wolfDen);
}

export function registerMemoryActions(wolfDen: string, actions: MemoryActions): void {
  getRegistry().set(wolfDen, actions);
}

export function unregisterMemoryActions(wolfDen: string, actions: MemoryActions): void {
  const registry = getRegistry();
  if (registry.get(wolfDen) === actions) registry.delete(wolfDen);
}

/** A graduation preview waits this long for the owner's answer (its token file and wolfd's in-memory copy both expire). */
export const GRADUATION_PREVIEW_TTL_MS = 6 * 60 * 60 * 1000;

// ─── Graduation ──────────────────────────────────────────────────────────────
// The wolf's tasks extension owns the Work client, the KB roots and the model for graduation; wolfd's routes reach them
// through this registry (same globalThis trick as the memory actions).

/** Why a graduation was refused, mapped by the server to an error code. */
export type GraduationFailure =
  /** The item is not ready (the message says why). */
  | "not_ready"
  /** The preview token is unknown, used, expired or for another item. */
  | "preview_stale"
  /** The item's feature thread has a turn in progress or running sub-agents: nothing is filed or approved until it is idle. */
  | "thread_running"
  /** No Work API, no KB roots or no model on this wolf. */
  | "unavailable"
  /** The drain/distill/write failed; nothing was archived. */
  | "failed";

export class GraduationError extends Error {
  readonly name = "GraduationError";
  constructor(
    readonly code: GraduationFailure,
    message: string,
  ) {
    super(message);
  }
}

/** The preview as the wire carries it (GraduationPreview in the protocol). */
export interface GraduationPreviewResult {
  itemId: string;
  kind: string;
  title: string;
  domain: string;
  contributions: Array<{
    id: string;
    title: string;
    summary: string;
    body: string;
    initiative: boolean;
    history: string[];
    target?: string;
    feature?: boolean;
  }>;
  foldedObservations: number;
  warnings: string[];
  blocked?: string;
  archive: Array<{ id: string; title: string }>;
  token: string;
  createdAt: string;
  readiness: { ready: boolean; reason?: string };
  /** The Record before and after the duplicate-removal tidy (hub previews only; absent on older ones). Nothing is written until the owner confirms. */
  record?: { before: string; after: string; status: "tidied" | "unchanged" | "skipped" | "already"; reason?: string };
  /** What the preview's model calls cost against the per-graduation cap (hub previews only). */
  cost?: { tidyUsd: number; totalUsd: number; capUsd: number };
}

export interface GraduationConfirmResult {
  /** The approval request the wolf filed on the hub: the owner's approval graduates, nothing is sent before it. */
  requestId: string;
  /** `filed`: a new request; `pending`: one was already waiting. */
  status: "filed" | "pending";
  entries: string[];
  archived: string[];
  lateFolded: number;
  /** Conversations unbound from the item and its tasks. */
  unbound: number;
  /** Non-blocking things that failed after the graduation happened. */
  warnings?: string[];
}

export interface GraduationActions {
  /** Distill and return the preview (writes the confirmation token). Throws GraduationError. */
  preview(id: string): Promise<GraduationPreviewResult>;
  /** Check the token, fold late observations, ship, then file a graduate approval request (the hub sends, graduates and archives on approval). Throws GraduationError. */
  confirm(id: string, token: string, callerConversation?: number): Promise<GraduationConfirmResult>;
  /** The newest stored preview of this item that has not expired (its token file survives a restart), if any. */
  pendingPreview(id: string): Promise<GraduationPreviewResult | undefined>;
  /** The pending observations in this wolf's pool a graduation of the item folds (the item and its descendants), per work item. */
  observations(id: string): Promise<GraduationObservationCount>;
}

export interface GraduationObservationCount {
  total: number;
  byWork: Array<{ id: string; title?: string; count: number }>;
}

const GRADUATION_REGISTRY = Symbol.for("wolfpack.graduationActions");
function getGraduationRegistry(): Map<string, GraduationActions> {
  const g = globalThis as Record<symbol, unknown>;
  return (g[GRADUATION_REGISTRY] ??= new Map<string, GraduationActions>()) as Map<string, GraduationActions>;
}

export function graduationActionsFor(wolfDen: string): GraduationActions | undefined {
  return getGraduationRegistry().get(wolfDen);
}
export function registerGraduationActions(wolfDen: string, actions: GraduationActions): void {
  getGraduationRegistry().set(wolfDen, actions);
}
export function unregisterGraduationActions(wolfDen: string, actions: GraduationActions): void {
  const r = getGraduationRegistry();
  if (r.get(wolfDen) === actions) r.delete(wolfDen);
}

/**
 * Whether the feature thread bound to a work item is busy (a turn in progress, or running sub-agents). wolfd registers the
 * check for its den; the graduation wiring and `task_graduate` ask it before filing. `exceptConversation` leaves out the
 * caller's own turn (the agent calling task_graduate from that very thread is running by definition).
 * Returns a short reason when busy, undefined when idle or unknown.
 */
export type ThreadRunningCheck = (workItemId: string, exceptConversation?: number) => string | undefined;

/** The refusal text for a running thread: one wording for the tool, the routes and the console. */
export const THREAD_RUNNING_MESSAGE = "thread still running";

const THREAD_RUNNING_REGISTRY = Symbol.for("wolfpack.threadRunningCheck");
function getThreadRunningRegistry(): Map<string, ThreadRunningCheck> {
  const g = globalThis as Record<symbol, unknown>;
  return (g[THREAD_RUNNING_REGISTRY] ??= new Map<string, ThreadRunningCheck>()) as Map<string, ThreadRunningCheck>;
}
export function threadRunningCheckFor(wolfDen: string): ThreadRunningCheck | undefined {
  return getThreadRunningRegistry().get(wolfDen);
}
export function registerThreadRunningCheck(wolfDen: string, check: ThreadRunningCheck): void {
  getThreadRunningRegistry().set(wolfDen, check);
}
export function unregisterThreadRunningCheck(wolfDen: string, check: ThreadRunningCheck): void {
  const r = getThreadRunningRegistry();
  if (r.get(wolfDen) === check) r.delete(wolfDen);
}
