"use client";
// The frame's one data seam (F17e-4). Everything the shell chrome reads (the thread list, which wolves are online, what needs the owner)
// comes through the hooks below, and nothing else in the sidebar or the bell imports a loader or an api. F17f's switch to React Query
// changes this file only; the return shapes (Load<T>) stay.
import type { AnyThreadSummary } from "@wolfpack/protocol";
import { useEffect, useMemo, useState } from "react";
import { useRuntime } from "../app/app";
import { PREF_KEYS } from "../prefs/keys";
import { useLoad, type Load } from "../app/use-load";
import type { Api } from "../sdk";
import { createApiThreadApi, createSdkThreadApi, createSettingsWriter, selectThreadApi, threadSourceFrom, type ThreadApi, type ThreadSource } from "../../systems/thread/api";
import { createBrowserEnv } from "../../systems/thread/model/dictation";
import { createWarmMinter } from "../../systems/thread/model/warm-minter";
import type { ComposerDeps } from "../../systems/thread/views/ThreadPage";

/** The topic the hub maps to needs-you.changed (shared/events/hub.ts). */
export const NEEDS_YOU_TOPIC = "needs-you";

export interface FrameWolf {
	name: string;
	online: boolean;
}

type Reload = () => Promise<void>;

/** Every thread, newest data on a thread event. */
export function useFrameThreads(): { load: Load<AnyThreadSummary[]>; reload: Reload } {
	const rt = useRuntime();
	return useLoad("frame.threads", () => createSdkThreadApi(rt.client.api).listThreads(), { topic: "thread.events" });
}

/** The wolves and whether each is online, for the dots beside the thread groups. */
export function useFramePresence(): { load: Load<FrameWolf[]>; reload: Reload } {
	const rt = useRuntime();
	return useLoad(
		"frame.presence",
		async () => (await rt.client.api.wolves.list()).items.map((w) => ({ name: w.name, online: w.state === "online" })),
		{ topic: "pack.machines" },
	);
}

/** What waits for the owner (cards, approvals, conflicts). */
export function useFrameNeedsYou(): { load: Load<Awaited<ReturnType<Api["needsYou"]["list"]>>>; reload: Reload } {
	const rt = useRuntime();
	return useLoad("needs-you", () => rt.client.api.needsYou.list({}), { topic: NEEDS_YOU_TOPIC });
}

/** The thread api the hub pref `console.thread-source` selects (the same switch the thread page makes). Null until the pref is read: the floating bar waits on it. */
export function useFrameThreadApi(): ThreadApi | null {
	const rt = useRuntime();
	const [source, setSource] = useState<ThreadSource | null>(null);
	useEffect(() => {
		let gone = false;
		rt.client.prefs.read(PREF_KEYS.threadSource).then(
			(r) => { if (!gone) setSource(threadSourceFrom(r.value)); },
			() => { if (!gone) setSource("sdk"); },
		);
		return () => { gone = true; };
	}, [rt]);
	return useMemo(() => (source === null ? null : selectThreadApi(source, { sdk: createSdkThreadApi(rt.client.api), api: createApiThreadApi() })), [rt, source]);
}

/** What a composer needs beyond the thread api: draft storage (hub pref), thread settings, and dictation with its warm speech-to-text token (the SDK's stt.token). */
export function useFrameComposerDeps(): ComposerDeps {
	const rt = useRuntime();
	return useMemo<ComposerDeps>(() => {
		const write = createSettingsWriter(rt.client.api);
		const mintToken = async () => (await rt.client.api.stt.token()).token;
		const warm = createWarmMinter(mintToken);
		return {
			draftPort: {
				read: async () => (await rt.client.prefs.read(PREF_KEYS.composerDrafts)).value,
				write: (v) => rt.client.prefs.write(PREF_KEYS.composerDrafts, v),
			},
			updateSettings: (id, patch) => write(id, patch),
			dictationEnv: createBrowserEnv({ mint: warm.mint, mintFresh: () => createWarmMinter(mintToken).mint(), refresh: warm.refresh }),
		};
	}, [rt]);
}

/** The thread's git line for the pane header (repo · base → branch). Null until the workspace service is on the new plumbing (F17f): the old header read it from /workspace. */
export function useFrameThreadGit(_threadId: string): { label: string } | null {
	return null;
}
