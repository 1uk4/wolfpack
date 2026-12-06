"use client";

/**
 * /activity (work-wolfpack-vIPcNeB, ported): the hub's activity history, newest first. The filters are the page's hash query (so a graph node can
 * link here with `?target=<node id>`); "Load more" follows the hub's cursor. Reads through the SDK (`api.activity.history`).
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { hashRoute, type PanelViewProps } from "../../../shared/manifest";
import { usePaneHeader } from "../../../shared/panes/pane-header";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import { useHistoryLoader } from "../hooks";
import { HISTORY_FILTER_KEYS, historyQueryFromParams } from "../model/history-query";
import { initialHistory, reduceHistory } from "../model/history-state";
import { ActivityHistoryView, type HistoryFilters } from "./ActivityHistoryView";

/** The graph's focus link (its manifest's `links.focus`, pinned in tests/systems/activity/graph-link.test.ts: a system may not import another). */
const graphFocus = (nodeId: string): string => hashRoute("/kb", { focus: nodeId });

const messageOf = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

export function ActivityPage({ onFocusNode }: PanelViewProps = {}) {
	const loadHistory = useHistoryLoader();
	const query = useHashQuery();
	const key = query.toString();
	const filters = useMemo<HistoryFilters>(() => {
		const out: HistoryFilters = {};
		const q = new URLSearchParams(key);
		for (const k of HISTORY_FILTER_KEYS) {
			const v = q.get(k)?.trim();
			if (v) out[k] = v;
		}
		return out;
	}, [key]);
	const [state, dispatch] = useReducer(reduceHistory, initialHistory);
	const [attempt, setAttempt] = useState(0);
	// Docked in the Knowledge panel (it has onFocusNode) the page header belongs to Knowledge: no row count there.
	usePaneHeader(onFocusNode ? {} : { status: state.status === "ready" ? <span className="text-xs text-muted-foreground">{state.rows.length} {state.rows.length === 1 ? "row" : "rows"}{state.nextCursor ? "+" : ""}</span> : undefined });

	// Bumped whenever the filters or the attempt change: a Load more answer that belongs to an older request is dropped.
	const request = useRef(0);

	useEffect(() => {
		let live = true;
		request.current += 1;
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

	const onMore = useCallback(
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

	return (
		<ActivityHistoryView
			status={state.status}
			rows={state.rows}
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
