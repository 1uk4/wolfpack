"use client";
// @deprecated Kept only for shell/needs-you-bell.tsx. TODO: delete once shell/needs-you-bell.tsx uses the needs-you hooks (shared/query/needs-you-hooks.ts, F17e).
// No other file may import it (tests/shared/data-layer-guard.test.ts).
// The one data-loading hook for views. It returns a Load<T>, refetches on a topic event (debounced) and on a resync, and keeps a device
// snapshot so a hub that does not answer shows the saved copy with an "as of" time. Only "the hub did not answer" falls back to the snapshot
// (no answer, timeout, 502/503/504); a refusal (401, 403, other 4xx or 5xx) is shown as an error, because a saved copy would hide it.
import { isHubUnreachable } from "@wolfpack/client/browser";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTopic } from "../events";
import { useRuntime } from "./app";
import { refusalText } from "./refusal";

export type Load<T> =
	| { status: "idle" }
	| { status: "loading" }
	| { status: "error"; message: string }
	| { status: "ready"; data: T; /** Set when the data is a saved copy: the hub did not answer. */ asOf: string | null };

export interface UseLoadOptions {
	/** Refetch on events of this topic and on its resync. */
	topic?: string;
	/** Save the answer as a device snapshot under the key and fall back to it when the hub is unreachable. Default true. */
	snapshot?: boolean;
	/** A burst of events becomes one refetch after this many ms. Default 300. */
	debounceMs?: number;
}

/** Where a snapshot lives: per hub (origin and mode), so a console paired with another hub never shows this one's data. */
export function snapshotKey(rt: { mode: { mode: string; baseUrl: string } }, key: string): string {
	const origin = typeof window !== "undefined" ? window.location.origin : "";
	return `${origin}|${rt.mode.mode}|${rt.mode.baseUrl}|${key}`;
}

/** `key` names the data (null: nothing to load yet, the load stays idle). The fetcher may change every render; the key decides when to refetch. */
export function useLoad<T>(key: string | null, fetcher: () => Promise<T>, opts: UseLoadOptions = {}): { load: Load<T>; reload: () => Promise<void> } {
	const rt = useRuntime();
	const [load, setLoad] = useState<Load<T>>(key === null ? { status: "idle" } : { status: "loading" });
	const live = useRef(true);
	const gen = useRef({ n: 0 }).current;
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const fetcherRef = useRef(fetcher);
	fetcherRef.current = fetcher;
	const keep = opts.snapshot !== false;
	const snapKey = key !== null && keep ? snapshotKey(rt, key) : null;

	const fetchNow = useCallback(async () => {
		if (!live.current || key === null) return;
		const mine = ++gen.n;
		const stale = () => !live.current || mine !== gen.n;
		try {
			const data = await fetcherRef.current();
			if (stale()) return;
			if (snapKey) rt.snapshots.put(snapKey, data).catch(() => undefined);
			setLoad({ status: "ready", data, asOf: null });
		} catch (e) {
			if (stale()) return;
			if (snapKey && isHubUnreachable(e)) {
				const saved = await rt.snapshots.get<T>(snapKey).catch(() => undefined);
				if (stale()) return;
				if (saved) { setLoad({ status: "ready", data: saved.value, asOf: saved.asOf }); return; }
			}
			setLoad({ status: "error", message: refusalText(e) });
		}
	}, [key, snapKey, rt.snapshots, gen]);

	useEffect(() => {
		live.current = true;
		setLoad(key === null ? { status: "idle" } : { status: "loading" });
		void fetchNow();
		return () => {
			live.current = false;
			gen.n++;
			if (timer.current) clearTimeout(timer.current);
		};
	}, [fetchNow, key, gen]);

	const soon = useCallback(() => {
		if (timer.current) clearTimeout(timer.current);
		timer.current = setTimeout(() => void fetchNow(), opts.debounceMs ?? 300);
	}, [fetchNow, opts.debounceMs]);
	useTopic(opts.topic ?? null, soon, () => void fetchNow());
	return { load, reload: fetchNow };
}
