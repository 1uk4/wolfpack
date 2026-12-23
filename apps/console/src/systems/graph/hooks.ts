"use client";
// Graph's hooks: the only thing the graph page calls for the hub's data.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueries, useQueryClient } from "@tanstack/react-query";
import { KB_ACTIVITY_LIMIT, kbActivityKey, kbActivityQuery, type Decision, type KbChangeRow } from "../../shared/query/kb-decisions";
import { REPLAY_DOMAINS, replayDomains, sequentialEnabled } from "./model/kb-replay";
import type { KbPendingItem } from "./model/live/kb-life";
import { createGraphPrefs } from "./api";
import { EMPTY_GROUPS, type GraphGroups } from "./model/groups";
import type { ThreadFact } from "./model/graduate";
import { useRuntime } from "../../shared/app/app";
import { useServiceMutation, useServiceQuery, type MutationShape, type QueryShape } from "../../shared/query/hooks";
import {
  graphPrefsFor,
  mutations,
  queries,
  readPending,
  readPresence,
  type BranchTrees,
  type GraduationView,
  type GraphData,
  type KbEntryView,
  type PresenceSnapshot,
  type WorkRecordView,
} from "./service";

export { graphPrefsFor };
export type { BranchTrees, GraduationView, GraphData, KbEntryView, PresenceSnapshot, WorkRecordView };

/** Where the item's graduation stands (null: nothing to ask). */
export function useGraduation(id: string | null): QueryShape<GraduationView> {
  const api = useRuntime().client.api;
  return useServiceQuery(id === null ? null : queries.graduation(api, id));
}

export function usePreviewGraduation(): MutationShape<{ id: string }, unknown> {
  return useServiceMutation(mutations.previewGraduation(useRuntime().client.api));
}

export function useConfirmGraduation(): MutationShape<{ id: string; token: string }, unknown> {
  return useServiceMutation(mutations.confirmGraduation(useRuntime().client.api));
}

/** The work item behind the pane's node (null: nothing to read). */
export function useWorkRecord(id: string | null): QueryShape<WorkRecordView> {
  const api = useRuntime().client.api;
  return useServiceQuery(id === null ? null : queries.record(api, id));
}

/** The KB entry behind the pane's node (null: nothing to read). */
export function useKbEntry(id: string | null): QueryShape<KbEntryView> {
  const api = useRuntime().client.api;
  return useServiceQuery(id === null ? null : queries.entry(api, id));
}

/** The map, kept fresh by `graph.changed`. */
export function useGraph(): QueryShape<GraphData> {
  return useServiceQuery(queries.map(useRuntime().client.api));
}

/** The branch trees of the map's workspaces: read again every 30 s while the page is visible (a stale answer is dropped by the query's own latest-wins). */
export function useBranchTrees(wsIds: readonly string[]): QueryShape<BranchTrees> {
  // useRuntime runs on every render: called inside the ternary it ran only once workspaces existed, changing the hook order.
  const api = useRuntime().client.api;
  const q = useServiceQuery(wsIds.length === 0 ? null : queries.branches(api, wsIds));
  const refresh = q.refresh;
  useEffect(() => {
    if (wsIds.length === 0) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 30_000);
    return () => clearInterval(t);
  }, [wsIds.length, refresh]);
  return q;
}

/** The threads, for the Graduate guard (WK-16.6). */
export function useFeatureThreads(): QueryShape<ThreadFact[]> {
  return useServiceQuery(queries.threads(useRuntime().client.api));
}

/** The visual groups, kept in the hub prefs: shown at once on a change and saved whole (a failed save leaves the shown copy; the next load reads the stored one). */
export function useGraphGroups(): { groups: GraphGroups; changeGroups: (update: (cur: GraphGroups) => GraphGroups) => void } {
  const store = useRuntime().client.prefs;
  const prefs = useMemo(() => createGraphPrefs(store), [store]);
  const [groups, setGroups] = useState<GraphGroups>(EMPTY_GROUPS);
  useEffect(() => {
    let gone = false;
    void prefs.loadGroups().then(
      (g) => {
        if (!gone) setGroups(g);
      },
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [prefs]);
  const changeGroups = useCallback(
    (update: (cur: GraphGroups) => GraphGroups) => {
      setGroups((cur) => update(cur));
      void prefs.changeGroups(update);
    },
    [prefs],
  );
  return { groups, changeGroups };
}

/** A stable function that reads the presence snapshot (the live overlay calls it on attach, on resync and on retry). */
export function usePresenceReader(): () => Promise<PresenceSnapshot> {
  const api = useRuntime().client.api;
  return useCallback(() => readPresence(api), [api]);
}

/** A stable function that reads the curator's pending KB queue (the live overlay calls it on attach and every 20 s). */
export function usePendingReader(): () => Promise<KbPendingItem[]> {
  const api = useRuntime().client.api;
  return useCallback(() => readPending(api), [api]);
}

/** A stable function that reads the curator's decisions for a domain through the shared KB activity query (one cache with Activity); a read within 15 s of the last reuses it, so a waiting promote flight sees its decision soon. */
export function useDecisionsReader(): (domain: string) => Promise<readonly Decision[]> {
  const api = useRuntime().client.api;
  const qc = useQueryClient();
  return useCallback((domain) => qc.fetchQuery({ ...kbActivityQuery(api, domain), staleTime: 15_000 }).then((a) => a.decisions.items), [api, qc]);
}

/** The newest KB changes (one limit-200 read per domain, newest first) of the replay domains, read from the shared KB activity cache (same request as the graph's decisions read: no extra hub load, no polling). */
export function useKbChanges(): {
  data: KbChangeRow[] | undefined;
  truncated: boolean;
  error: Error | null;
  failed: string[];
  refresh: () => Promise<void>;
  allDomains: boolean;
} {
  const api = useRuntime().client.api;
  const qc = useQueryClient();
  const first = useQuery(kbActivityQuery(api, REPLAY_DOMAINS[0]!));
  const domains = replayDomains(first.data ? { source: first.data.source, domains: first.data.domains } : undefined);
  // Sequential: a domain's read starts only after the previous one settled (the hub is one CPU). The gate reads the query cache, which is current at render time.
  const enabled = sequentialEnabled(domains.map((d) => qc.getQueryState(kbActivityKey(d))));
  const rs = useQueries({ queries: domains.map((d, i) => ({ ...kbActivityQuery(api, d), enabled: enabled[i] })) });
  const settled = rs.length > 0 && rs.every((r) => r.data || r.error);
  const allDomains = domains.length > REPLAY_DOMAINS.length;
  const minute = Math.floor(Date.now() / 60_000);
  const anyData = rs.some((r) => r.data);
  // One string, so the dep list keeps its size while the number of queries grows (a spread changed it between renders).
  const stamp = rs.map((r) => r.dataUpdatedAt).join(",");
  const data = useMemo(() => {
    if (!settled || !anyData) return undefined;
    return rs.flatMap((r) => (r.data ? r.data.changes.domains.flatMap((d) => d.items) : []));
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [settled, anyData, minute, stamp]);
  // A read that came back at the request limit may have cut its oldest batch.
  const truncated = rs.some((r) => r.data && r.data.changes.domains.some((d) => d.items.length >= KB_ACTIVITY_LIMIT));
  const failed = domains.filter((_, i) => rs[i]?.error && !rs[i]?.data);
  const error = data ? null : ((rs.find((r) => r.error)?.error as Error | null | undefined) ?? null);
  const key = failed.join(",");
  const all = domains.join(",");
  const refresh = useCallback(async () => {
    const list = (key ? key : all).split(",").filter(Boolean);
    for (const d of list) await qc.refetchQueries({ queryKey: kbActivityKey(d), exact: true });
  }, [qc, key, all]);
  return { data, truncated, error, failed, refresh, allDomains };
}
