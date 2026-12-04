"use client";
// Thread's hooks: what /threads calls to get its adapter and the composer's ports.
import { useMemo } from "react";
import { useRuntime } from "../../shared/app/app";
import { useServiceQuery } from "../../shared/query/hooks";
import type { ThreadApi } from "./api";
import { createBrowserEnv } from "./model/dictation";
import { createWarmMinter } from "./model/warm-minter";
import { draftPortFor, mintSttToken, queries, settingsWriterFor, threadApiFor } from "./service";
import type { ComposerDeps } from "./views/ThreadPage";

/** The adapter for the thread source the hub pref names; null until the pref is read. */
export function useThreadApi(): ThreadApi | null {
	const rt = useRuntime();
	const source = useServiceQuery(queries.source(rt.client.prefs)).data ?? null;
	return useMemo(() => (source === null ? null : threadApiFor(source, rt.client.api)), [rt, source]);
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
