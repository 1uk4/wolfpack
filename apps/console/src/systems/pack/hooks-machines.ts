"use client";
// Pack machine cards: hooks beyond the shared ones. The health poll is a timer over the query's own refresh (the shared query layer has no refetch interval).
import { useEffect, useRef } from "react";
import { useRuntime } from "../../shared/app/app";
import { useServiceMutation, type QueryShape } from "../../shared/query/hooks";
import { machineMutations } from "./service-machines";

/** The poll the old health bar used as its fallback: every 8 s, doubling after each failed read up to 60 s, back to 8 s after a good one. */
export const HEALTH_POLL_MS = 8000;
export const HEALTH_POLL_MAX_MS = 60000;

export function useHealthRefresh(q: Pick<QueryShape<unknown>, "refresh" | "error">, baseMs: number = HEALTH_POLL_MS): void {
	const state = useRef({ refresh: q.refresh, failed: 0 });
	state.current.refresh = q.refresh;
	state.current.failed = q.error ? Math.max(state.current.failed, 1) : 0;
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		let stopped = false;
		const next = () => {
			const wait = Math.min(HEALTH_POLL_MAX_MS, baseMs * 2 ** Math.min(state.current.failed, 6));
			timer = setTimeout(async () => {
				if (stopped) return;
				try { await state.current.refresh(); } catch { /* the query keeps the error */ }
				if (state.current.failed > 0) state.current.failed++;
				if (!stopped) next();
			}, wait);
		};
		next();
		return () => { stopped = true; if (timer) clearTimeout(timer); };
	}, [baseMs]);
}

export function useSetChannel() {
	return useServiceMutation(machineMutations.setChannel(useRuntime().client.api));
}
