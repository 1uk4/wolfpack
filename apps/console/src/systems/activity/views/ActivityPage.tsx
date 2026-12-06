"use client";

/**
 * /activity (work-wolfpack-vIPcNeB, ported): the hub's activity history, newest first. The filters are the page's hash query (so a graph node can
 * link here with `?target=<node id>`); "Load more" follows the hub's cursor. Reads through the SDK (`api.activity.history`).
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { hashRoute, type PanelViewProps } from "../../../shared/manifest";
import { usePaneHeader } from "../../../shared/panes/pane-header";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import { activityInScope, actorFilter } from "../../../shared/panel-scope";
import { useFeatureChildIds } from "../../../shared/query/frame-hooks";
import { useHistoryLoader } from "../hooks";
import { HISTORY_FILTER_KEYS, historyQueryFromParams } from "../model/history-query";
import { wantMorePages } from "../model/scope-paging";
import { initialHistory, reduceHistory } from "../model/history-state";
import { ActivityHistoryView, type HistoryFilters } from "./ActivityHistoryView";

/** The graph's focus link (its manifest's `links.focus`, pinned in tests/systems/activity/graph-link.test.ts: a system may not import another). */
const graphFocus = (nodeId: string): string => hashRoute("/kb", { focus: nodeId });

const messageOf = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

export function ActivityPage({ onFocusNode, scope }: PanelViewProps = {}) {
	const loadHistory = useHistoryLoader();
	const query = useHashQuery();
	const key = query.toString();
	const wolf = scope?.wolf;
	const filters = useMemo<HistoryFilters>(() => {
		const out: HistoryFilters = {};
		const q = new URLSearchParams(key);
		for (const k of HISTORY_FILTER_KEYS) {
			const v = q.get(k)?.trim();
			if (v) out[k] = v;
		}
		const actor = actorFilter(out.actor, { wolf }).value; // a wolf in scope is the hub's actor filter; the form shows it locked, so no typed actor competes
		if (actor) out.actor = actor;
		return out;
	}, [key, wolf]);
	// A feature in scope keeps the rows whose target is that feature or one of its child items (from the work item's children).
	const feature = scope?.feature;
	const { ids: children, truncated } = useFeatureChildIds(feature);
	const [state, dispatch] = useReducer(reduceHistory, initialHistory);
	const [attempt, setAttempt] = useState(0);
	// Docked in the Knowledge panel (it has onFocusNode) the page header belongs to Knowledge: no row count there.
	usePaneHeader(onFocusNode ? {} : { status: state.status === "ready" ? <span className="text-xs text-muted-foreground">{state.rows.length} {state.rows.length === 1 ? "row" : "rows"}{state.nextCursor ? "+" : ""}</span> : undefined });

	// Bumped whenever the filters or the attempt change: a Load more answer that belongs to an older request is dropped.
	const request = useRef(0);
	// Pages auto-loaded since the last user action (a load or a Load more click).
	const extra = useRef(0);

	useEffect(() => {
		let live = true;
		request.current += 1;
		extra.current = 0;
		dispatch({ type: "load" });
		loadHistory(historyQueryFromParams(new URLSearchParams(filters)))
			.then((r) => {
				if (!live) return;
				if (r.kind === "page") dispatch({ type: "loaded", rows: r.rows, nextCursor: r.nextCursor });
				else dispatch({ type: "empty" }); // 403/404: nothing to show; 401: the shell shows the sign-in path
			})
			.catch((e: unknown) => live && dispatch({ type: "failed", message: messageOf(e, "Could not load activity.") }));
		return () => {
			live = false;
		};
	}, [loadHistory, filters, attempt]);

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
				.catch((e: unknown) => { if (!stale()) dispatch({ type: "more-failed", message: messageOf(e, "Could not load more.") }); });
		},
		[loadHistory, filters],
	);
	const onMore = useCallback((cursor: string) => { extra.current = 0; loadMore(cursor); }, [loadMore]);

	const rows = useMemo(() => (feature ? state.rows.filter((r) => activityInScope(r, feature, children)) : state.rows), [state.rows, feature, children]);
	// A feature filter runs over the loaded page only: keep fetching (bounded) while it finds few rows.
	useEffect(() => {
		if (state.status !== "ready" || state.loadingMore || state.moreError || !state.nextCursor) return;
		if (!wantMorePages({ scoped: !!feature, matches: rows.length, nextCursor: state.nextCursor, extraPages: extra.current })) return;
		extra.current += 1;
		loadMore(state.nextCursor);
	}, [state.status, state.loadingMore, state.moreError, state.nextCursor, feature, rows.length, loadMore]);

	return (
		<ActivityHistoryView
			status={state.status}
			rows={rows}
			childrenTruncated={!!feature && truncated}
			actorLocked={scope?.wolf}
			scoped={!!feature}
			nextCursor={state.nextCursor}
			message={state.message}
			loadingMore={state.loadingMore}
			moreError={state.moreError}
			filters={filters}
			graphHref={graphFocus}
			onFocusNode={onFocusNode}
			onMore={onMore}
			onRetry={() => setAttempt((n) => n + 1)}
			onApply={(f) => {
				goTo(hashRoute("/activity", f));
			}}
		/>
	);
}
