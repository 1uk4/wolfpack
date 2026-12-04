"use client";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { useRuntime } from "../../../shared/app/app";
import { PREF_KEYS } from "../../../shared/prefs/keys";
import { parseHash } from "../../../shared/shell/hash-router";
import { createApiThreadApi, createSdkThreadApi, selectThreadApi, threadSourceFrom, type ThreadApi, type ThreadSource } from "../api";
import { ThreadList } from "./ThreadList";
import { createSettingsWriter } from "../api/settings";
import { createBrowserEnv } from "../model/dictation";
import { createWarmMinter } from "../model/warm-minter";
import { ThreadPage, type ComposerDeps } from "./ThreadPage";

function subscribe(onChange: () => void): () => void {
	window.addEventListener("hashchange", onChange);
	return () => window.removeEventListener("hashchange", onChange);
}

/** `#/threads` is the list; `#/threads?id=<thread>` is one thread (`?wolf=<name>` narrows the list). Pure given the api. */
export function ThreadsRoute({ api, hash, composer }: { api: ThreadApi; hash: string; composer?: ComposerDeps }): ReactNode {
	const { query } = parseHash(hash);
	const id = query.get("id");
	if (id) return <ThreadPage api={api} id={id} hash={hash} {...(composer ? { composer } : {})} />;
	return <ThreadList api={api} {...(query.get("wolf") ? { wolf: query.get("wolf")! } : {})} />;
}

/** The /threads page: picks the source from the hub pref, builds the adapter from the runtime's SDK client. */
export function ThreadsPage(): ReactNode {
	const rt = useRuntime();
	const hash = useSyncExternalStore(subscribe, () => window.location.hash, () => "");
	const [source, setSource] = useState<ThreadSource | null>(null);
	useEffect(() => {
		let gone = false;
		rt.client.prefs.read(PREF_KEYS.threadSource).then(
			(r) => { if (!gone) setSource(threadSourceFrom(r.value)); },
			() => { if (!gone) setSource("sdk"); },
		);
		return () => { gone = true; };
	}, [rt]);
	const api = useMemo(
		() => (source === null ? null : selectThreadApi(source, { sdk: createSdkThreadApi(rt.client.api), api: createApiThreadApi() })),
		[rt, source],
	);
	const composer = useMemo<ComposerDeps>(() => {
		const write = createSettingsWriter(rt.client.api);
		return {
			draftPort: {
				read: async () => (await rt.client.prefs.read(PREF_KEYS.composerDrafts)).value,
				write: (v) => rt.client.prefs.write(PREF_KEYS.composerDrafts, v),
			},
			updateSettings: (id, patch) => write(id, patch),
			dictationEnv: createBrowserEnv((() => {
				const mintToken = async () => (await rt.client.api.stt.token()).token;
				const warm = createWarmMinter(mintToken);
				return { mint: warm.mint, mintFresh: () => createWarmMinter(mintToken).mint(), refresh: warm.refresh };
			})()),
		};
	}, [rt]);
	if (!api) return <p className="p-4 text-sm text-neutral-500">Loading.</p>;
	return <ThreadsRoute api={api} hash={hash} composer={composer} />;
}
