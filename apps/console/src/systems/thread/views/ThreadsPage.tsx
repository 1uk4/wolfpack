"use client";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { useRuntime } from "../../../shared/app/app";
import { PREF_KEYS } from "../../../shared/prefs/keys";
import { parseHash } from "../../../shared/shell/hash-router";
import { createApiThreadApi, createSdkThreadApi, selectThreadApi, threadSourceFrom, type ThreadApi, type ThreadSource } from "../api";
import { ThreadList } from "./ThreadList";
import { ThreadView } from "./ThreadView";

function subscribe(onChange: () => void): () => void {
	window.addEventListener("hashchange", onChange);
	return () => window.removeEventListener("hashchange", onChange);
}

/** `#/threads` is the list; `#/threads?id=<thread>` is one thread (`?wolf=<name>` narrows the list). Pure given the api. */
export function ThreadsRoute({ api, hash }: { api: ThreadApi; hash: string }): ReactNode {
	const { query } = parseHash(hash);
	const id = query.get("id");
	if (id) return <ThreadView api={api} id={id} />;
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
		() => (source === null ? null : selectThreadApi(source, { sdk: createSdkThreadApi(rt.client.api as never), api: createApiThreadApi() })),
		[rt, source],
	);
	if (!api) return <p className="p-4 text-sm text-neutral-500">Loading.</p>;
	return <ThreadsRoute api={api} hash={hash} />;
}
