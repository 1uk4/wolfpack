"use client";
// Thread's hooks: what /threads calls to get its adapter and the composer's ports.
import { useQueryClient } from "@tanstack/react-query";
import type { ThreadCost, ThreadGit } from "@wolfpack/protocol";
import { useEffect, useMemo, useRef } from "react";
import { useRuntime } from "../../shared/app/app";
import { useServiceQuery, type QueryShape } from "../../shared/query/hooks";
import type { ThreadApi } from "./api";
import { createBrowserEnv } from "./model/dictation";
import { createWarmMinter } from "./model/warm-minter";
import { COST_SETTLE_MS, costQuery, draftPortFor, gitQuery, keys, mintSttToken, queries, settingsWriterFor, threadApiFor } from "./service";
import type { ComposerDeps } from "./views/ThreadPage";

/** The adapter for the thread source the hub pref names; null until the pref is read. */
export function useThreadApi(): ThreadApi | null {
	const rt = useRuntime();
	const source = useServiceQuery(queries.source(rt.client.prefs)).data ?? null;
	return useMemo(() => (source === null ? null : threadApiFor(source, rt.client.api)), [rt, source]);
}

/** One thread's git row (null: no worktree, or the server does not know the thread). Kept fresh by that thread's events and by `useThreadTurnEnd`. */
export function useThreadGit(threadId: string): QueryShape<ThreadGit | null> {
	return useServiceQuery(gitQuery(useRuntime().client.api, threadId));
}

/** One thread's usage totals (null: the server does not know the thread). Refreshed by `useThreadTurnEnd`. */
export function useThreadCost(threadId: string): QueryShape<ThreadCost | null> {
	return useServiceQuery(costQuery(useRuntime().client.api, threadId));
}

/** Call with the thread's working flag: when a turn ends (true to false) the git row and cost are read again, and the cost once more COST_SETTLE_MS later (cancelled on unmount). */
export function useThreadTurnEnd(threadId: string, working: boolean): void {
	const client = useQueryClient();
	const was = useRef(working);
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	useEffect(() => {
		if (was.current && !working) {
			void client.invalidateQueries({ queryKey: keys.git(threadId) });
			void client.invalidateQueries({ queryKey: keys.cost(threadId) });
			if (timer.current !== undefined) clearTimeout(timer.current);
			timer.current = setTimeout(() => { timer.current = undefined; void client.invalidateQueries({ queryKey: keys.cost(threadId) }); }, COST_SETTLE_MS);
		}
		was.current = working;
	}, [client, threadId, working]);
	useEffect(() => () => { if (timer.current !== undefined) clearTimeout(timer.current); }, []);
}

/** The composer's ports: the draft store, the settings write and the dictation environment. */
export function useComposerDeps(): ComposerDeps {
	const rt = useRuntime();
	return useMemo<ComposerDeps>(() => {
		const write = settingsWriterFor(rt.client.api);
		return {
			draftPort: draftPortFor(rt.client.prefs),
			updateSettings: (id, patch) => write(id, patch),
			dictationEnv: createBrowserEnv((() => {
				const mintToken = () => mintSttToken(rt.client.api);
				const warm = createWarmMinter(mintToken);
				return { mint: warm.mint, mintFresh: () => createWarmMinter(mintToken).mint(), refresh: warm.refresh };
			})()),
		};
	}, [rt]);
}
