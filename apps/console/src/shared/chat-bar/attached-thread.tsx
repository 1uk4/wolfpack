"use client";

/**
 * The ONE thread the floating chat bar talks to, and what its switcher reads (the wolf roster and each wolf's thread list).
 *
 * Which thread: `useBarThread()` (the focused pane's thread, else the other pane's, else the last one held). A deliberate `attach()`
 * (the switcher, a den button, a card) overrides it until the panes show a different thread; `detach()` clears it the same way.
 * Navigation otherwise never touches it. Docking is not a state: when the focused pane shows the attached thread its composer is the chat
 * (the bar moves into the pane's dock slot), elsewhere the bar floats.
 *
 * The lists come through the frame hooks (useFramePresence, useFrameThreads), which refetch on thread and presence events; "working" is the
 * attached row's `status === "busy"` plus an optimistic flag between a send and the first busy/idle report.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AnyThreadSummary } from "@wolfpack/protocol";
import { buildSwitcher, loadMinimized, saveAttached, saveMinimized } from "../thread/chat-bar";
import { hasPagePendingAsk, subscribePagePending } from "../thread/page-pending";
import { pickHomeThread } from "../thread/home-thread";
import { isFinishedRun, isLoopRunId } from "../thread/loop-run";
import { isSettled, type SubagentState } from "../thread/subagents";
import { threadSlug } from "../thread/thread-adapter";
import type { AttachedRef, BarThread, KeyValueStore, SwitcherGroup, ThreadsByWolf, WolfLite } from "../thread/chat-bar";
import { FEATURE_GRADUATED } from "../../systems/thread/model/thread-closed";
import { useBarThread } from "../panes/bar-thread";
import { useLayoutOptional } from "../panes/pane-context";
import { useSystems } from "../shell/systems-context";
import { focusedThread } from "./chat-bar-io";
import { useRunReturn } from "./run/run-open";
import { useThreadLookup, type ThreadLookup } from "../query/frame-hooks";
import { useFramePresence, useFrameThreads, type FrameWolf } from "../shell/frame-data";

const CLOSED_PLAIN = "This thread is closed";
/** Never the owner-closed reason, so no Reopen is offered for a subagent. */
const SUBAGENT_FINISHED = "This subagent has finished";

export interface AttachedThreadApi {
  attached: AttachedRef | null;
  /** The stored thread has been read (post-mount). */
  ready: boolean;
  /** The hub/roster lists: still loading, failed (the bar shows an error with Retry), or read. */
  loadState: "loading" | "error" | "ready";
  /** The quiet one-liner after a fallback to the home thread. */
  minimized: boolean;
  setMinimized: (v: boolean, save?: boolean) => void;
  restoreMinimized: () => void;
  /** Attachments pending in a thread page's composer: the floating chat cannot send them and says so. */
  pageAttachments: { threadId: string; count: number } | null;
  setPageAttachments: (threadId: string, count: number) => void;
  wolves: readonly WolfLite[];
  threads: ThreadsByWolf;
  groups: SwitcherGroup[];
  /** The attached thread's row (undefined until the lists loaded). */
  attachedThread: BarThread | undefined;
  /** A turn is running on the attached thread. */
  working: boolean;
  pending: boolean;
  /** Why the bar is read-only (undefined otherwise, a finished loop run included): shown with Stop while a turn runs, and Reopen when the owner closed it. */
  closedReason: string | undefined;
  /** The bar just sent: show "working" until the wolf reports the turn's status. */
  markSent: () => void;
  /** A send failed: drop the optimistic "working". */
  clearSent: () => void;
  attach: (ref: { wolf: string; threadId: string; slug?: string }) => void;
  back: AttachedRef | null;
  /** Clear the attached thread (its draft stays in the draft store). */
  detach: () => void;
  refresh: () => void;
}

const Ctx = createContext<AttachedThreadApi | null>(null);

/** Null outside the provider (a standalone render): the bar then draws nothing. */
export function useAttachedThread(): AttachedThreadApi | null {
  return useContext(Ctx);
}

const wolfOf = (threadId: string): string => (threadId.includes("/") ? threadId.slice(0, threadId.indexOf("/")) : "");

/** A thread summary as the bar's roster reads it. */
export function barThreadOf(t: AnyThreadSummary): BarThread {
  return {
    id: t.id,
    title: t.title,
    kind: t.kind,
    ...(t.status ? { status: t.status } : {}),
    ...(t.closed || t.archived ? { closed: true } : {}),
    ...(t.parentThreadId ? { parentThreadId: t.parentThreadId } : {}),
    ...(t.agent ? { agent: t.agent } : {}),
    ...((t as { state?: string }).state ? { state: (t as { state?: string }).state } : {}),
    ...(t.taskId ? { taskId: t.taskId } : {}),
    ...(t.openerThreadId ? { openerThreadId: t.openerThreadId } : {}),
    ...(t.lastActiveAt ? { lastActiveAt: t.lastActiveAt } : {}),
    ...(t.settings && "color" in t.settings && typeof (t.settings as { color?: unknown }).color === "string"
      ? { settings: { color: (t.settings as { color: string }).color } }
      : {}),
  };
}

/** Every thread of the hub grouped by wolf (the shape the switcher model reads). */
export function threadsByWolf(all: readonly AnyThreadSummary[], wolves: readonly WolfLite[]): ThreadsByWolf {
  const out: Record<string, BarThread[]> = {};
  for (const w of wolves) out[w.name] = [];
  for (const t of all) (out[t.wolf] ??= []).push(barThreadOf(t));
  return out;
}

const wolfLite = (w: FrameWolf): WolfLite => ({ name: w.name, status: w.online ? "online" : "offline", ...(w.color ? { color: w.color } : {}) });

const browserStore = (): KeyValueStore | null => {
  try {
    return typeof window === "undefined" ? null : (window.localStorage ?? null);
  } catch {
    return null;
  }
};

const NOT_READ: ThreadLookup = { thread: undefined, gone: false, pending: false };
const useNoLookup = (): ThreadLookup => NOT_READ;

/** The provider over the frame's data. */
export function AttachedThreadProvider({ children }: { children: ReactNode }): ReactNode {
  const presence = useFramePresence();
  const threads = useFrameThreads();
  const wolves = useMemo<WolfLite[]>(() => (presence.load.status === "ready" ? presence.load.data.map(wolfLite) : []), [presence.load]);
  const all = useMemo<ByWolf | undefined>(
    () => (threads.load.status === "ready" ? threadsByWolf(threads.load.data, wolves) : undefined),
    [threads.load, wolves],
  );
  const reload = useCallback(() => void Promise.all([presence.reload(), threads.reload()]), [presence, threads]);
  const closedReasons = useMemo(
    () => Object.fromEntries((threads.load.status === "ready" ? threads.load.data : []).map((t) => [t.id, t.closedReason])),
    [threads.load],
  );
  const loadState =
    presence.load.status === "error" || threads.load.status === "error" ? "error" : all !== undefined && presence.load.status === "ready" ? "ready" : "loading";
  return (
    <AttachedThreadState
      wolves={wolves}
      threads={all ?? {}}
      loaded={all !== undefined}
      loadState={loadState}
      reload={reload}
      closedReasons={closedReasons}
      useLookup={useThreadLookup}
    >
      {children}
    </AttachedThreadState>
  );
}
type ByWolf = ThreadsByWolf;

/** The state over given lists: the provider above feeds it the frame's, a test feeds it its own. */
export function AttachedThreadState({
  wolves,
  threads,
  loaded,
  loadState = "ready",
  reload,
  closedReasons,
  storage,
  useLookup = useNoLookup,
  children,
}: {
  wolves: readonly WolfLite[];
  threads: ThreadsByWolf;
  /** The thread list has been read once (before that an unknown row is not "gone"). */
  loaded: boolean;
  loadState?: "loading" | "error" | "ready";
  reload: () => void;
  /** Why a closed thread closed, by thread id (the summary's `closedReason`). */
  closedReasons?: Readonly<Record<string, string | undefined>>;
  storage?: KeyValueStore | null;
  useLookup?: (threadId: string | null) => ThreadLookup;
  children: ReactNode;
}): ReactNode {
  const store = storage === undefined ? browserStore() : storage;
  const storeRef = useRef(store);
  storeRef.current = store;
  const barThread = useBarThread();
  const layout = useLayoutOptional()?.layout ?? null;
  const { systems } = useSystems();
  const [ready, setReady] = useState(false);
  const [minimized, setMinimizedState] = useState(false);
  // A deliberate attach: wins until the panes show another thread (`from` is the bar thread it was made over).
  const [manual, setManual] = useState<{ id: string; from: string | null } | null>(null);
  // A deliberate detach, or a closed thread that settled: the bar has nothing attached until the panes move on.
  const [dropped, setDropped] = useState<{ id: string; from: string | null } | null>(null);
  const [sent, setSent] = useState(false);
  const [pageAttachments, setPageAttachmentsState] = useState<{ threadId: string; count: number } | null>(null);
  const setPageAttachments = useCallback(
    (threadId: string, count: number) =>
      setPageAttachmentsState((prev) =>
        count === 0 ? (prev?.threadId === threadId ? null : prev) : prev?.threadId === threadId && prev.count === count ? prev : { threadId, count },
      ),
    [],
  );

  useEffect(() => {
    setMinimizedState(loadMinimized(storeRef.current));
    setReady(true);
  }, []);

  // The panes moved on to another thread: the deliberate choices lapse.
  const manualLive = manual && manual.from === barThread ? manual : null;
  const droppedLive = dropped && dropped.from === barThread ? dropped : null;
  const candidate = manualLive?.id ?? barThread;

  const listedRow = candidate ? threads[wolfOf(candidate)]?.find((t) => t.id === candidate) : undefined;
  // The list leaves out loop runs, archived threads and settled subagents: an unlisted one is read by id, a loop run at once.
  const found = useLookup(!listedRow && candidate && (loaded || isLoopRunId(candidate)) ? candidate : null);
  const row = listedRow ?? (found.thread ? barThreadOf(found.thread) : undefined);
  const list = candidate ? threads[wolfOf(candidate)] : undefined;
  // A thread that is gone (deleted, on a wolf whose list is known) detaches. A closed or archived one stays attached, read-only: the bar shows why and Reopen.
  const gone = !!candidate && loaded && !!list && !row && found.gone;
  const attachedId = !candidate || droppedLive?.id === candidate || gone ? null : candidate;
  const wolf = attachedId ? wolfOf(attachedId) : "";
  const attached = useMemo<AttachedRef | null>(
    () => (attachedId && wolf ? { wolf, threadId: attachedId, slug: threadSlug(wolf, attachedId) } : null),
    [attachedId, wolf],
  );
  const attachedThread = attachedId ? row : undefined;
  const pending = !!attachedId && !isLoopRunId(attachedId) && found.pending;
  // Over another page, a settled subagent is read-only like a closed thread: the bar must not quietly send to a finished child.
  // On the child's own page the bar is the composer, and a message there resumes it. Read from the focused pane: `barThread` outlives the page.
  const onOwnPage = !!layout && focusedThread(layout, systems) === candidate;
  const child = !!row && (row.kind === "subagent" || !!row.parentThreadId);
  const finished = child && (row.closed || (!onOwnPage && isSettled(row as { state?: SubagentState })));
  const closedReason = !attachedId
    ? undefined
    : finished
      ? SUBAGENT_FINISHED
      : row?.closed && !isFinishedRun(row)
        ? (closedReasons?.[attachedId] ?? found.thread?.closedReason ?? (row.status === "busy" ? FEATURE_GRADUATED : CLOSED_PLAIN))
        : undefined;

  const attach = useCallback<AttachedThreadApi["attach"]>(
    (ref) => {
      setSent(false);
      setDropped(null);
      setManual({ id: ref.threadId, from: barThread });
      saveAttached(storeRef.current, { wolf: ref.wolf, threadId: ref.threadId, slug: ref.slug ?? threadSlug(ref.wolf, ref.threadId) });
      reload();
    },
    [barThread, reload],
  );
  const detach = useCallback(() => {
    setSent(false);
    setManual(null);
    if (candidate) setDropped({ id: candidate, from: barThread });
    saveAttached(storeRef.current, null);
  }, [barThread, candidate]);

  const back = useRunReturn(attached, attach);

  // Auto-attach: once the lists have loaded with nothing to attach to, the owner's own wolf's home thread is attached, once per session.
  const autoDecided = useRef(false);
  useEffect(() => {
    if (!ready || autoDecided.current) return;
    if (candidate) {
      autoDecided.current = true;
      return;
    }
    const home = pickHomeThread(wolves, threads);
    if (home) {
      autoDecided.current = true;
      attach(home);
    } else if (loaded && wolves.every((w) => w.status === "offline" || threads[w.name])) autoDecided.current = true;
  }, [ready, candidate, wolves, threads, loaded, attach]);

  const setMinimized = useCallback((v: boolean, save = true) => {
    setMinimizedState(v);
    if (save) saveMinimized(storeRef.current, v);
  }, []);
  const restoreMinimized = useCallback(() => setMinimizedState(loadMinimized(storeRef.current)), []);
  const markSent = useCallback(() => setSent(true), []);
  const clearSent = useCallback(() => setSent(false), []);
  const rowStatus = attachedThread?.status;
  // A report of the turn's status (idle or needs-you) ends the optimistic "sent".
  useEffect(() => {
    if (rowStatus && rowStatus !== "busy") setSent(false);
  }, [rowStatus]);
  // An optimistic "sent" must not stick when no status report ever arrives (an instant turn, a lost frame, a row that never loaded): it lapses after 4s.
  useEffect(() => {
    if (!sent || rowStatus === "busy") return;
    const t = setTimeout(() => setSent(false), 4000);
    return () => clearTimeout(t);
  }, [sent, rowStatus]);
  const working = rowStatus === "busy" || sent;

  // A thread page publishes "a paged ask is pending here" (page-pending.ts); the switcher counts it even before the list row says needs-you.
  const [pagePendingTick, setPagePendingTick] = useState(0);
  useEffect(() => subscribePagePending(() => setPagePendingTick((n) => n + 1)), []);
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- pagePendingTick is the store's change signal; the predicate reads the store itself
  const groups = useMemo(() => buildSwitcher(wolves, threads, hasPagePendingAsk), [wolves, threads, pagePendingTick]);
  const value = useMemo<AttachedThreadApi>(
    () => ({
      attached,
      ready,
      loadState,
      minimized,
      setMinimized,
      restoreMinimized,
      pageAttachments,
      setPageAttachments,
      wolves,
      threads,
      groups,
      attachedThread,
      working,
      pending,
      closedReason,
      markSent,
      clearSent,
      attach,
      back,
      detach,
      refresh: reload,
    }),
    [
      attached,
      ready,
      loadState,
      minimized,
      setMinimized,
      restoreMinimized,
      pageAttachments,
      setPageAttachments,
      wolves,
      threads,
      groups,
      attachedThread,
      working,
      pending,
      closedReason,
      markSent,
      clearSent,
      attach,
      back,
      detach,
      reload,
    ],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
