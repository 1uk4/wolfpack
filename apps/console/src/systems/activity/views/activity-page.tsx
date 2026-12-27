"use client";

/**
 * /activity (work-wolfpack-vIPcNeB, ported): the hub's activity history, newest first. The history is narrowed by the page's hash query (so a graph node can
 * link here with `?target=<node id>`); "Load more" follows the hub's cursor. Reads through the SDK (`api.activity.history`).
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { hashRoute, type PanelViewProps } from "../../../shared/manifest";
import { usePaneHeader } from "../../../shared/panes/pane-header";
import { goTo, openPane, useHashQuery } from "../../../shared/shell/route-seam";
import { activityInScope } from "../../../shared/panel-scope";
import { useFeatureChildIds } from "../../../shared/query/frame-hooks";
import { useEntryTitle, useHistoryLoader, useKbDecisions, useLocalPack } from "../hooks";
import { HISTORY_FILTER_KEYS, historyQueryFromParams } from "../model/history-query";
import { wantAutoFill } from "../model/auto-fill";
import { hideHeartbeats } from "../model/hide-heartbeats";
import { mergeRuns } from "../model/merge-runs";
import { wantMorePages } from "../model/scope-paging";
import { initialHistory, reduceHistory } from "../model/history-state";
import { useFramePresence } from "../../../shared/shell/frame-data";
import { wolfHex } from "../../../shared/shell/sidebar-parts";
import { ActivityHistoryView } from "./activity-history-view";
import { DecisionsContext, EntryLookupContext, type EntryLookup } from "./entry-title";

/** The graph's focus link (its manifest's `links.focus`, pinned in tests/systems/activity/graph-link.test.ts: a system may not import another). */
const graphFocus = (nodeId: string): string => hashRoute("/kb", { focus: nodeId });

/** Work's item address (its manifest's `links.item`): a system may not import another, so the page builds the same hash. */
const workItem = (id: string): string => hashRoute("/work", { id });

/** Knowledge's entry address (its manifest's `links.entry`): a system may not import another, so the page builds the same hash. */
const entryHref = (id: string): string => hashRoute("/kb/entry", { id });

const messageOf = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

export function ActivityPage({ onFocusNode, scope, docked }: PanelViewProps = {}) {
  const loadHistory = useHistoryLoader();
  const local = useLocalPack();
  const entryTitle = useEntryTitle();
  const entryLookup = useMemo<EntryLookup>(() => ({ title: entryTitle, href: entryHref }), [entryTitle]);
  const query = useHashQuery();
  const key = query.toString();
  const wolf = scope?.wolf;
  const filters = useMemo<Record<string, string>>(() => {
    const out: Record<string, string> = { limit: "200" }; // the hub's largest page: hidden rows thin a small one
    const q = new URLSearchParams(key);
    for (const k of HISTORY_FILTER_KEYS) {
      const v = q.get(k)?.trim();
      if (v) out[k] = v;
    }
    if (wolf) out.actor = wolf; // a wolf in scope is the hub's actor filter
    return out;
  }, [key, wolf]);
  // A feature in scope keeps the rows whose target is that feature or one of its child items (from the work item's children).
  const feature = scope?.feature;
  const { ids: children, truncated } = useFeatureChildIds(feature);
  const [state, dispatch] = useReducer(reduceHistory, initialHistory);
  const [attempt, setAttempt] = useState(0);
  const presence = useFramePresence().load;
  const wolfHexOf = (w: string): string | undefined => wolfHex(presence.status === "ready" ? presence.data.find((x) => x.name === w)?.color : undefined);
  // Docked in the Knowledge panel (it has onFocusNode) the page header belongs to Knowledge: no row count there.
  usePaneHeader(
    onFocusNode
      ? {}
      : {
          status:
            state.status === "ready" ? (
              <span className="text-xs text-muted-foreground">
                {state.rows.length} {state.rows.length === 1 ? "row" : "rows"}
                {state.nextCursor ? "+" : ""}
              </span>
            ) : undefined,
        },
  );

  // Bumped whenever the filters or the attempt change: a Load more answer that belongs to an older request is dropped.
  const request = useRef(0);
  // Pages auto-loaded since the last user action (a load or a Load more click).
  const extra = useRef(0);

  useEffect(() => {
    if (local) return;
    let live = true;
    request.current += 1;
    extra.current = 0;
    dispatch({ type: "load" });
    loadHistory(historyQueryFromParams(new URLSearchParams(filters)))
      .then((r) => {
        if (!live) return;
        if (r.kind === "page") dispatch({ type: "loaded", rows: r.rows, nextCursor: r.nextCursor });
        else if (r.kind === "empty") dispatch({ type: "failed", message: "Could not load activity." }); // 403/404: the hub cannot answer, which is an error to retry, not an empty list
        else dispatch({ type: "empty" }); // 401: the shell shows the sign-in path
      })
      .catch((e: unknown) => live && dispatch({ type: "failed", message: messageOf(e, "Could not load activity.") }));
    return () => {
      live = false;
    };
  }, [loadHistory, filters, attempt, local]);

  const loadMore = useCallback(
    (cursor: string) => {
      const mine = request.current;
      const stale = () => mine !== request.current;
      dispatch({ type: "more" });
      loadHistory({ ...historyQueryFromParams(new URLSearchParams(filters)), cursor })
        .then((r) => {
          if (stale()) return;
          if (r.kind === "page") dispatch({ type: "appended", rows: r.rows, nextCursor: r.nextCursor });
          else dispatch({ type: "more-end", endOfList: r.kind === "empty" }); // 403/404: the end of the list; 401: the shell shows the sign-in path
        })
        .catch((e: unknown) => {
          if (!stale()) dispatch({ type: "more-failed", message: messageOf(e, "Could not load more.") });
        });
    },
    [loadHistory, filters],
  );
  const onMore = useCallback(
    (cursor: string) => {
      extra.current = 0;
      loadMore(cursor);
    },
    [loadMore],
  );

  const rows = useMemo(() => (feature ? state.rows.filter((r) => activityInScope(r, feature, children)) : state.rows), [state.rows, feature, children]);
  // One cached read of the curator's decisions per domain with a promote row on screen.
  const promoteDomains = useMemo(
    () => [...new Set(rows.filter((r) => r.verb === "memory-promote" && r.domain && r.data?.kind !== "work").map((r) => r.domain!))],
    [rows],
  );
  const decisions = useKbDecisions(promoteDomains);
  const visibleCount = useMemo(() => mergeRuns(hideHeartbeats(rows)).length, [rows]);
  // A feature filter runs over the loaded page only: keep fetching (bounded) while it finds few rows.
  useEffect(() => {
    if (state.status !== "ready" || state.loadingMore || state.moreError || !state.nextCursor) return;
    const scoped = wantMorePages({ scoped: !!feature, matches: rows.length, nextCursor: state.nextCursor, extraPages: extra.current });
    const thin = wantAutoFill({
      visible: visibleCount,
      nextCursor: state.nextCursor,
      loading: state.loadingMore,
      failed: !!state.moreError,
      extraPages: extra.current,
    });
    if (!scoped && !thin) return;
    extra.current += 1;
    loadMore(state.nextCursor);
  }, [state.status, state.loadingMore, state.moreError, state.nextCursor, feature, rows.length, visibleCount, loadMore]);

  return (
    <EntryLookupContext.Provider value={entryLookup}>
      <DecisionsContext.Provider value={decisions}>
        <ActivityHistoryView
          wolfHex={wolfHexOf}
          status={state.status}
          rows={rows}
          childrenTruncated={!!feature && truncated}
          scoped={!!feature}
          nextCursor={state.nextCursor}
          message={state.message}
          local={local}
          loadingMore={state.loadingMore}
          moreError={state.moreError}
          graphHref={graphFocus}
          onFocusNode={onFocusNode}
          docked={docked}
          workHref={workItem}
          onOpenWork={(id) => (docked ? openPane(`/work?id=${encodeURIComponent(id)}`) : goTo(workItem(id)))}
          onMore={onMore}
          onRetry={() => setAttempt((n) => n + 1)}
        />
      </DecisionsContext.Provider>
    </EntryLookupContext.Provider>
  );
}
