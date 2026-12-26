"use client";
// Workspaces' hooks: data for the page, plus the live event stream that keeps change sets current.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createLiveHub } from "../../shared/workspaces/live-hub";
import { createWorkspaceStore, type StoreSet } from "../../shared/workspaces/events-store";
import { useRuntime } from "../../shared/app/app";
import { demoBackend, isOffline, realBackend, type Backend } from "./service";

export { isDenied, isOffline, setLabel, setOptionLabel } from "./service";
export type { Backend, CleanupPlan, CleanupResults, RebuildJob, RebuildPlan } from "./service";

/** `demo` comes from the view (it reads the route); this hook never reads the route. */
export function useBackend(demo: boolean): Backend {
  const api = useRuntime().client.api;
  return useMemo(() => (demo ? demoBackend() : realBackend(api)), [api, demo]);
}

const HUB = Symbol("workspaces.liveHub");
type WithHub = Backend & { [HUB]?: ReturnType<typeof createLiveHub> };
/** One live hub per backend (kept on the backend itself, no module state): every hook on the page and in the thread panel shares one stream per wolf. */
function hubOf(b: Backend) {
  const w = b as WithHub;
  return (w[HUB] ??= createLiveHub({
    open: (wolf, signal) => b.events(wolf, signal),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  }));
}

export interface Loaded<T> {
  data: T | undefined;
  error: (Error & { status?: number }) | null;
  loading: boolean;
  offline: boolean;
  refresh: () => void;
}
/** One async read, re-run when `deps` change or `refresh` is called; an aborted run never lands. */
export function useRead<T>(run: ((signal: AbortSignal) => Promise<T>) | null, deps: readonly unknown[]): Loaded<T> {
  const [s, setS] = useState<{ data?: T; error: Error | null; loading: boolean }>({ error: null, loading: run !== null });
  const [n, setN] = useState(0);
  const ref = useRef(run);
  ref.current = run;
  useEffect(() => {
    const go = ref.current;
    if (!go) return setS({ error: null, loading: false });
    const ac = new AbortController();
    setS((p) => ({ ...(p.data !== undefined ? { data: p.data } : {}), error: null, loading: true }));
    go(ac.signal).then(
      (data) => !ac.signal.aborted && setS({ data, error: null, loading: false }),
      (e: unknown) => !ac.signal.aborted && setS({ error: e instanceof Error ? e : new Error(String(e)), loading: false }),
    );
    return () => ac.abort();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n, run === null]);
  return { data: s.data, error: s.error, loading: s.loading, offline: isOffline(s.error), refresh: useCallback(() => setN((x) => x + 1), []) };
}

/** The change sets of every thread of a wolf, kept live by shared/workspaces/events-store: a change event refetches that set only, resync refetches all. */
export function useWolfChanges(
  b: Backend,
  wolf: string | null,
  threadIds: readonly string[],
  main?: { workspace: string; ids: readonly string[] },
): { sets: StoreSet[]; treeStamp: number; liveAt: number; loading: boolean; error: Error | null; offline: boolean; refresh: () => void } {
  const ids = useRef(threadIds);
  ids.current = threadIds;
  const idKey = threadIds.join(",");
  // The workspace is part of the fetch key so a switch refetches; the set filter uses the thread ids alone.
  const key = `${main?.workspace ?? ""}|${idKey}`;
  const mainRef = useRef(main);
  mainRef.current = main;
  const [status, setStatus] = useState<{ loading: boolean; error: Error | null }>({ loading: true, error: null });
  const [liveAt, setLiveAt] = useState(0);
  const [n, setN] = useState(0);
  const store = useMemo(
    () =>
      createWorkspaceStore({
        fetchSet: (id, threadId) => b.changeSet(wolf ?? "", threadId, id),
        fetchAll: async () =>
          (
            await Promise.all(
              ids.current.map((id) =>
                b.changes(wolf ?? "", id, undefined, mainRef.current && mainRef.current.ids.includes(id) ? mainRef.current.workspace : undefined),
              ),
            )
          ).flat(),
      }),
    [b, wolf],
  );
  const state = useSyncExternalStore(store.subscribe, store.get, store.get);
  useEffect(() => {
    if (!wolf) return;
    let gone = false;
    setStatus({ loading: true, error: null });
    store.refetchAll().then(
      () => !gone && setStatus({ loading: false, error: null }),
      (e: unknown) => !gone && setStatus({ loading: false, error: e instanceof Error ? e : new Error(String(e)) }),
    );
    return () => void (gone = true);
  }, [store, wolf, key, n]);
  useEffect(() => {
    if (!wolf) return;
    return hubOf(b).subscribe(wolf, (e) => {
      void store.handle(e).then(
        () => {
          if (e.type === "workspace.change") setLiveAt(Date.now());
        },
        () => {
          /* a refetch failed: the next frame or poll retries */
        },
      );
    });
  }, [b, store, wolf, n]);
  const sets = useMemo(() => Object.values(state.sets).filter((s) => idKey.split(",").includes(s.threadId)), [state, idKey]);
  return { sets, treeStamp: state.treeStamp, liveAt, ...status, offline: isOffline(status.error), refresh: useCallback(() => setN((x) => x + 1), []) };
}
