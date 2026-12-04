"use client";
// The frame's one data seam (F17e-4). Everything the shell chrome reads (the thread list, which wolves are online, what needs the owner)
// comes through the hooks below, and nothing else in the sidebar or the bell imports a loader or an api. F17f's switch to React Query
// changes this file only; the return shapes (Load<T>) stay.
import type { AnyThreadSummary } from "@wolfpack/protocol";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRuntime } from "../app/app";
import { PREF_KEYS } from "../prefs/keys";
import { useLoad, type Load } from "../app/use-load";
import type { Api, UpdatesView } from "../sdk";
import { createApiThreadApi, createSdkThreadApi, createSettingsWriter, selectThreadApi, threadSourceFrom, type ThreadApi, type ThreadSource } from "../../systems/thread/api";
import { createBrowserEnv } from "../../systems/thread/model/dictation";
import { createWarmMinter } from "../../systems/thread/model/warm-minter";
import type { ComposerDeps } from "../../systems/thread/views/ThreadPage";
import { createPrefCell, type PrefCell } from "../../systems/graph/api/prefs";
import { useUpdates } from "../../systems/updates/api";
import { hasWolfPrefs, NO_WOLF_PREFS, OLD_PINS_KEY, oldPinsOf, wolfPrefsOf, type WolfPrefs } from "./wolf-prefs";

const oldPins = () => {
	try { return oldPinsOf(window.localStorage.getItem(OLD_PINS_KEY)); } catch { return null; }
};
const forgetOldPins = () => {
	try { window.localStorage.removeItem(OLD_PINS_KEY); } catch { /* private mode */ }
};

/** The topic the hub maps to needs-you.changed (shared/events/hub.ts). */
export const NEEDS_YOU_TOPIC = "needs-you";

export interface FrameWolf {
	name: string;
	online: boolean;
	/** The wolf's chosen palette colour (wolf.yaml `color`), when it has one. */
	color?: string;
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
		async () => (await rt.client.api.wolves.list()).items.map((w) => ({ name: w.name, online: w.state === "online", ...(typeof (w as { color?: unknown }).color === "string" ? { color: (w as { color: string }).color } : {}) })),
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

/**
 * Which wolves the owner pinned or moved to the Den, kept in the hub pref `console.sidebar` (key `wolfPrefs`, merged over what else
 * the pref holds). `save` shows the change at once and writes it behind; a hub that cannot be read or written leaves it for this page only.
 */
export function useFrameWolfPrefs(): { prefs: WolfPrefs; save: (next: WolfPrefs) => void } {
	const rt = useRuntime();
	const cell = useMemo<PrefCell | null>(() => (rt.client.prefs ? createPrefCell(rt.client.prefs, PREF_KEYS.sidebar) : null), [rt]);
	const [prefs, setPrefs] = useState<WolfPrefs>(NO_WOLF_PREFS);
	useEffect(() => {
		let live = true;
		cell?.load().then((stored) => {
			if (!live) return;
			// First run on the hub: the old console kept pins in this browser. Move them over once, then forget them.
			const old = hasWolfPrefs(stored) ? null : oldPins();
			if (old) {
				setPrefs(old);
				void cell.update((s) => ({ ...(typeof s === "object" && s !== null ? s : {}), wolfPrefs: old })).then(() => forgetOldPins(), () => undefined);
				return;
			}
			setPrefs(wolfPrefsOf(stored));
		}, () => undefined);
		return () => { live = false; };
	}, [cell]);
	const save = useCallback((next: WolfPrefs) => {
		setPrefs(next);
		void cell?.update((stored) => ({ ...(typeof stored === "object" && stored !== null ? stored : {}), wolfPrefs: next }));
	}, [cell]);
	return { prefs, save };
}

/** Close, reopen or remove a feature thread. Each rejects with the server's message. */
export function useFrameThreadActions(): { close: (id: string) => Promise<void>; reopen: (id: string) => Promise<void>; remove: (id: string) => Promise<void> } {
	const rt = useRuntime();
	return useMemo(() => {
		const api = createSdkThreadApi(rt.client.api);
		const change = async (id: string, patch: { closed: boolean }) => {
			if (!api.update) throw new Error("This source cannot change threads.");
			await api.update(id, patch);
		};
		return {
			close: (id) => change(id, { closed: true }),
			reopen: (id) => change(id, { closed: false }),
			remove: async (id) => {
				if (!api.remove) throw new Error("This source cannot remove threads.");
				await api.remove(id);
			},
		};
	}, [rt]);
}

/** The thread's git line for the pane header (repo · base → branch). Null until the workspace service is on the new plumbing (F17f): the old header read it from /workspace. */
export function useFrameThreadGit(_threadId: string): { label: string } | null {
	return null;
}

/** What is behind a newer release, for the sidebar's update notice. */
export function useFrameUpdates(): { load: Load<UpdatesView> } {
	return { load: useUpdates().load };
}

// ---- F17e-4c: update cards, release notes, what's new (all through the updates system's existing api) ----
import { ranCommand } from "../app/command-result";
import { useWritesEnabled } from "../app/app";
import { useNotes, type NotesView } from "../../systems/updates/api";

/** "Update now" for one component on one machine: the same machine command the Updates page sends. Rejects with plain words. */
export function useFrameUpdateNow(): { canWrite: boolean; start: (machine: string, component: string) => Promise<void> } {
	const rt = useRuntime();
	const canWrite = useWritesEnabled();
	const start = useCallback(async (machine: string, component: string) => {
		await ranCommand(rt.client.api.machines.command({ path: { id: machine }, body: { kind: "update.run", args: { component } } }));
	}, [rt]);
	return { canWrite, start };
}

/** The release notes of one release; idle until `want` is set. */
export function useFrameReleaseNotes(want: { component: string; version: string } | null): { load: Load<NotesView> } {
	return { load: useNotes(want).load };
}
