"use client";

/**
 * /activity (work-wolfpack-vIPcNeB): the hub's activity history, newest first. The filters are the page's query params (so a graph node can link
 * here with `?target=<node id>`); "Load more" follows the hub's cursor. The browser calls the console's /api/activity/history, which proxies
 * the hub with the caller's own bearer.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { ActivityHistoryRowWire } from "@wolfpack/protocol";
import { HISTORY_FILTER_KEYS } from "@/src/core";
import { ActivityHistoryView, type HistoryFilters } from "./activity-history-view";

type Loaded = { state: "loading" | "ready" | "error"; rows: ActivityHistoryRowWire[]; nextCursor?: string; message?: string };

/** What the console proxy answers: the hub page mapped back to rows and nextCursor (server/pack/activity-history-api.ts). */
type ProxyPage = { rows: ActivityHistoryRowWire[]; nextCursor?: string };

async function fetchPage(query: URLSearchParams): Promise<ProxyPage> {
	const res = await fetch(`/api/activity/history?${query}`);
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `Activity history failed (${res.status})`);
	}
	return (await res.json()) as ProxyPage;
}

export function ActivityHistory() {
	const params = useSearchParams();
	const router = useRouter();
	const pathname = usePathname();
	const key = params.toString();
	const filters = useMemo<HistoryFilters>(() => {
		const out: HistoryFilters = {};
		for (const k of HISTORY_FILTER_KEYS) {
			const v = new URLSearchParams(key).get(k)?.trim();
			if (v) out[k] = v;
		}
		return out;
	}, [key]);
	const [data, setData] = useState<Loaded>({ state: "loading", rows: [] });
	const [more, setMore] = useState(false);
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		let live = true;
		setData({ state: "loading", rows: [] });
		fetchPage(new URLSearchParams(filters))
			.then((p) => live && setData({ state: "ready", rows: p.rows, nextCursor: p.nextCursor }))
			.catch((e: unknown) => live && setData({ state: "error", rows: [], message: e instanceof Error ? e.message : "Could not load activity." }));
		return () => {
			live = false;
		};
	}, [filters, attempt]);

	const onMore = useCallback(
		(cursor: string) => {
			setMore(true);
			fetchPage(new URLSearchParams({ ...filters, cursor }))
				.then((p) => setData((d) => ({ state: "ready", rows: [...d.rows, ...p.rows], nextCursor: p.nextCursor })))
				.catch((e: unknown) => setData((d) => ({ ...d, state: "error", message: e instanceof Error ? e.message : "Could not load more." })))
				.finally(() => setMore(false));
		},
		[filters],
	);

	return (
		<ActivityHistoryView
			{...data}
			filters={filters}
			loadingMore={more}
			onMore={onMore}
			onRetry={() => setAttempt((n) => n + 1)}
			onApply={(f) => {
				const q = new URLSearchParams(f).toString();
				router.replace(q ? `${pathname}?${q}` : pathname);
			}}
		/>
	);
}
