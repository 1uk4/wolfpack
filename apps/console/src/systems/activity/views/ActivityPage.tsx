"use client";

/**
 * /activity (work-wolfpack-vIPcNeB, ported): the hub's activity history, newest first. The filters are the page's hash query (so a graph node can
 * link here with `?target=<node id>`); "Load more" follows the hub's cursor. Reads through the SDK (`api.activity.history`).
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { useRuntime } from "../../../shared/app/app";
import { hashRoute } from "../../../shared/manifest";
import { parseHash } from "../../../shared/shell/hash-router";
import { loadHistory } from "../api/history";
import { HISTORY_FILTER_KEYS, historyQueryFromParams } from "../model/history-query";
import { initialHistory, reduceHistory } from "../model/history-state";
import { ActivityHistoryView, type HistoryFilters } from "./ActivityHistoryView";

const subscribe = (fn: () => void) => {
	window.addEventListener("hashchange", fn);
	return () => window.removeEventListener("hashchange", fn);
};

/** The graph's focus link (its manifest's `links.focus`, pinned in tests/systems/activity/graph-link.test.ts: a system may not import another). */
const graphFocus = (nodeId: string): string => hashRoute("/graph", { focus: nodeId });

const messageOf = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

export function ActivityPage() {
	const { client } = useRuntime();
	const hash = useSyncExternalStore(subscribe, () => window.location.hash, () => "");
	const query = useMemo(() => parseHash(hash).query, [hash]);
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

	// Bumped whenever the filters or the attempt change: a Load more answer that belongs to an older request is dropped.
	const request = useRef(0);

	useEffect(() => {
		let live = true;
		request.current += 1;
		dispatch({ type: "load" });
		loadHistory(client, historyQueryFromParams(new URLSearchParams(filters)))
			.then((r) => {
				if (!live) return;
				if (r.kind === "page") dispatch({ type: "loaded", rows: r.rows, nextCursor: r.nextCursor });
				else dispatch({ type: "empty" }); // 403/404: nothing to show; 401: the shell shows the sign-in path
			})
			.catch((e: unknown) => live && dispatch({ type: "failed", message: messageOf(e, "Could not load activity.") }));
		return () => {
			live = false;
		};
	}, [client, filters, attempt]);

	const onMore = useCallback(
		(cursor: string) => {
			const mine = request.current;
			const stale = () => mine !== request.current;
			dispatch({ type: "more" });
			loadHistory(client, { ...historyQueryFromParams(new URLSearchParams(filters)), cursor })
				.then((r) => {
					if (stale()) return;
					if (r.kind === "page") dispatch({ type: "appended", rows: r.rows, nextCursor: r.nextCursor });
					else dispatch({ type: "more-end", endOfList: r.kind === "empty" }); // 403/404: the end of the list; 401: the shell shows the sign-in path
				})
				.catch((e: unknown) => { if (!stale()) dispatch({ type: "more-failed", message: messageOf(e, "Could not load more.") }); });
		},
		[client, filters],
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
			onMore={onMore}
			onRetry={() => setAttempt((n) => n + 1)}
			onApply={(f) => {
				window.location.hash = hashRoute("/activity", f);
			}}
		/>
	);
}
