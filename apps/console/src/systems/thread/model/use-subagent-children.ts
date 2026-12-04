"use client";
import { useEffect, useRef, useState } from "react";
import type { SubagentSummary } from "@wolfpack/protocol";
import { isSettled } from "./children";

export const CHILD_POLL_MS = 5000;
const MAX_BACKOFF_MS = 60_000;

export interface ChildPollerDeps {
	fetch(): Promise<SubagentSummary[]>;
	onChildren(children: SubagentSummary[]): void;
	schedule: { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void };
	/** False while the tab is hidden: nothing is fetched or scheduled. */
	visible(): boolean;
	/** True while the parent thread runs a turn: it may spawn a child at any moment, so the poll goes on. */
	busy?(): boolean;
}

/**
 * Polls a thread's children. TODO(child-updated event): no event announces a child change yet, so the list is read every 5 s
 * while any child is unsettled or the parent turn is busy, on every status change (`refresh`), and when the tab shows again. A failed read retries after 5, 10, 20 s ... up to 60 s,
 * but only while the parent is busy, a known child is unsettled, or nothing has loaded yet; otherwise it waits for the next `refresh` or tab show.
 */
export function createChildPoller(deps: ChildPollerDeps) {
	let handle: unknown = null;
	let stopped = true;
	let failures = 0;
	let run = 0;
	/** The last children read, null until one succeeds. */
	let last: SubagentSummary[] | null = null;
	const clear = () => { if (handle !== null) deps.schedule.clear(handle); handle = null; };
	const arm = (ms: number) => { handle = deps.schedule.set(() => { handle = null; void poll(); }, ms); };
	async function poll(): Promise<void> {
		clear();
		if (stopped || !deps.visible()) return;
		const mine = ++run;
		try {
			const children = await deps.fetch();
			if (stopped || mine !== run) return;
			failures = 0;
			last = children;
			deps.onChildren(children);
			if (deps.visible() && (children.some((c) => !isSettled(c)) || deps.busy?.())) arm(CHILD_POLL_MS);
		} catch {
			if (stopped || mine !== run) return;
			const ms = Math.min(MAX_BACKOFF_MS, CHILD_POLL_MS * 2 ** failures++);
			if (deps.visible() && (last === null || last.some((c) => !isSettled(c)) || deps.busy?.())) arm(ms);
		}
	}
	return {
		start(): void { stopped = false; failures = 0; void poll(); },
		stop(): void { stopped = true; run++; clear(); },
		/** Read now (a status change). */
		refresh(): void { void poll(); },
		/** The tab hid or showed: hidden stops the timer, shown reads at once. */
		visibilityChanged(): void { if (deps.visible()) void poll(); else clear(); },
	};
}

export interface ChildrenState {
	children: SubagentSummary[];
	/** The last read failed and nothing has loaded yet. */
	error: boolean;
	refresh(): void;
}

/** The children of thread `id`, kept fresh by polling while the page is visible. `turnKey` changes on every status change and triggers a read. */
export function useSubagentChildren(read: ((id: string) => Promise<SubagentSummary[]>) | undefined, id: string, turnKey?: unknown, parentBusy = false): ChildrenState {
	const busyRef = useRef(parentBusy);
	busyRef.current = parentBusy;
	const [children, setChildren] = useState<SubagentSummary[]>([]);
	const [error, setError] = useState(false);
	const poller = useRef<ReturnType<typeof createChildPoller> | null>(null);
	useEffect(() => {
		setChildren([]);
		setError(false);
		if (!read) return;
		const p = createChildPoller({
			fetch: async () => {
				try { const c = await read(id); setError(false); return c; } catch (e) { setError(true); throw e; }
			},
			onChildren: setChildren,
			busy: () => busyRef.current,
			schedule: { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
			visible: () => typeof document === "undefined" || document.visibilityState !== "hidden",
		});
		poller.current = p;
		const onVis = () => p.visibilityChanged();
		document.addEventListener("visibilitychange", onVis);
		p.start();
		return () => { document.removeEventListener("visibilitychange", onVis); p.stop(); poller.current = null; };
	}, [read, id]);
	const first = useRef(true);
	useEffect(() => {
		if (first.current) { first.current = false; return; }
		poller.current?.refresh();
	}, [turnKey]);
	return { children, error, refresh: () => poller.current?.refresh() };
}
