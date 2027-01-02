"use client";
// The uniform hook shapes of the data layer (decision 0105). A system's hooks.ts builds on these two; views never call useQuery or useMutation.
//   query hook    -> { data, error, isLoading, isFetching, refresh }
//   mutation hook -> { run, busy, error }
// Everything a hook needs comes in as a parameter (ids, filters, the SDK api), so the same system can be mounted twice at once (two panes).
import { V1ClientError, isHubUnreachable } from "@wolfpack/client/browser";
import { skipToken, useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { notOwnerText, refusalText } from "../app/refusal";
import { PERSIST_GC_TIME } from "./persist";

/** What QueryView draws: a query with its stored-copy note folded in (see `loadOf`). */
export type Load<T> =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; message: string; /** The hub error code, so a view can word a refusal itself. */ code?: string }
  | { status: "ready"; data: T; /** Set when the data is a stored copy: the hub did not answer. */ asOf: string | null };

/** What a service's `queries.*` returns: the key and the SDK call, nothing else. */
export interface QueryDef<T> {
  queryKey: QueryKey;
  /** Gets the abort signal: a query that loops (paging) stops when its last view unmounts. */
  queryFn: (ctx: { signal: AbortSignal }) => Promise<T>;
  /** `persist: true` keeps the answer on the device for offline reading. Leave it off for anything long or private. */
  meta?: { persist?: boolean };
  /** How long an answer counts as fresh, in ms (default: the client's). */
  staleTime?: number;
  pollMs?(data: T | undefined): number | false;
}

export interface QueryShape<T> {
  data: T | undefined;
  error: V1ClientError | null;
  /** First load, nothing to show yet. */
  isLoading: boolean;
  /** Any request in flight, including a background refresh over data already shown. */
  isFetching: boolean;
  /** True when `data` is a stored copy and the last refresh failed because the hub did not answer. */
  stale: boolean;
  /** ISO time of the data on screen. */
  updatedAt: string | null;
  refresh: () => Promise<void>;
}

export function asClientError(e: unknown): V1ClientError {
  if (e instanceof V1ClientError) {
    if (e.code === "forbidden") e.message = notOwnerText(e.message) ?? e.message; // in place: views compare the same object across renders
    return e;
  }
  return new V1ClientError("bad_response", e instanceof Error ? e.message : "The request failed.");
}

const SKIPPED: QueryKey = ["skipped"];

/** `def` null: nothing to ask yet (the query stays idle). */
export function useServiceQuery<T>(def: QueryDef<T> | null): QueryShape<T> {
  // A persisted answer is kept in memory as long as it may live on the device (the default 5 minutes would drop it from the device too).
  const q = useQuery({
    queryKey: def?.queryKey ?? SKIPPED,
    queryFn: def?.queryFn ?? skipToken,
    ...(def?.meta ? { meta: def.meta } : {}),
    ...(def?.staleTime !== undefined ? { staleTime: def.staleTime } : {}),
    ...(def?.pollMs ? { refetchInterval: (query: { state: { data: unknown } }) => def.pollMs!(query.state.data as T | undefined) } : {}),
    ...(def?.meta?.persist ? { gcTime: PERSIST_GC_TIME } : {}),
  });
  const refetch = q.refetch;
  const refresh = useCallback(async () => {
    await refetch();
  }, [refetch]);
  const error = q.error ? asClientError(q.error) : null;
  return {
    data: q.data,
    error,
    isLoading: def !== null && q.data === undefined && error === null,
    isFetching: q.isFetching,
    stale: q.data !== undefined && error !== null && isHubUnreachable(q.error),
    updatedAt: q.data !== undefined && q.dataUpdatedAt > 0 ? new Date(q.dataUpdatedAt).toISOString() : null,
    refresh,
  };
}

/** The shape QueryView draws: a stored copy stays on screen with its "as of" time while the hub is down; a refusal shows as an error. */
export function loadOf<T>(q: QueryShape<T>, idle = false): Load<T> {
  // Data stays on screen with its "as of" time only when the hub did not answer; a refusal (403, 5xx) is shown as an error, because a stored copy would hide it.
  if (q.data !== undefined && (q.error === null || q.stale)) return { status: "ready", data: q.data, asOf: q.stale ? q.updatedAt : null };
  if (q.error) return { status: "error", message: refusalText(q.error), ...(q.error.code ? { code: q.error.code } : {}) };
  if (idle) return { status: "idle" };
  return { status: "loading" };
}

export interface MutationDef<V, R> {
  mutationFn: (vars: V) => Promise<R>;
  /** Keys to invalidate once the write went through. */
  invalidate?: (vars: V, result: R) => readonly QueryKey[];
  /** Keys to invalidate when the write failed (a stale or conflicting write means the screen is out of date). */
  invalidateOnError?: (vars: V, error: V1ClientError) => readonly QueryKey[];
}

export type RunResult<R> = { ok: true; data: R } | { ok: false; error: V1ClientError };

export interface MutationShape<V, R> {
  /** Resolves with the outcome; never rejects. A failure is also in `error` until the next run. */
  run: (vars: V) => Promise<RunResult<R>>;
  busy: boolean;
  error: V1ClientError | null;
  /** Forget the last outcome (`error`). */
  reset: () => void;
}

export function useServiceMutation<V, R>(def: MutationDef<V, R>): MutationShape<V, R> {
  const client = useQueryClient();
  const m = useMutation({
    mutationFn: def.mutationFn,
    onSuccess: async (result, vars) => {
      await Promise.all((def.invalidate?.(vars, result) ?? []).map((queryKey) => client.invalidateQueries({ queryKey })));
    },
    onError: async (e, vars) => {
      await Promise.all((def.invalidateOnError?.(vars, asClientError(e)) ?? []).map((queryKey) => client.invalidateQueries({ queryKey })));
    },
  });
  const mutateAsync = m.mutateAsync;
  const run = useCallback(
    (vars: V) =>
      mutateAsync(vars).then(
        (data): RunResult<R> => ({ ok: true, data }),
        (e: unknown): RunResult<R> => ({ ok: false, error: asClientError(e) }),
      ),
    [mutateAsync],
  );
  return { run, busy: m.isPending, error: m.error ? asClientError(m.error) : null, reset: m.reset };
}

export interface Notice {
  ok: boolean;
  text: string;
}

/** Adds the owner-facing note to a mutation hook: `run(vars, "Saved.")` shows that text on success and the hub's refusal in plain words on failure. */
export function useNoticed<V, R>(
  m: MutationShape<V, R>,
  explain: (e: V1ClientError) => string = refusalText,
): { busy: boolean; notice: Notice | null; run: (vars: V, okText: string, onData?: (data: R) => void) => Promise<boolean> } {
  const [notice, setNotice] = useState<Notice | null>(null);
  const { run: inner } = m;
  const run = useCallback(
    async (vars: V, okText: string, onData?: (data: R) => void) => {
      setNotice(null);
      const r = await inner(vars);
      if (r.ok) onData?.(r.data);
      setNotice(r.ok ? { ok: true, text: okText } : { ok: false, text: explain(r.error) });
      return r.ok;
    },
    [inner, explain],
  );
  return { busy: m.busy, notice, run };
}

/** For a row that tracks its own save state (`useRowSaves`): the data of a run, or the failure thrown so the row shows it. */
export async function unwrap<R>(result: Promise<RunResult<R>>): Promise<R> {
  const r = await result;
  if (!r.ok) throw r.error;
  return r.data;
}
