"use client";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useRuntime } from "../../../shared/app/app";
import { createGraphSource } from "../api/source";
import { loadGraph } from "../api/load";
import { createGraphPrefs, type PositionsPref } from "../api/prefs";
import { DEFAULT_RENDER_SETTINGS, type GraphRenderSettings } from "../model/render-settings";
import { EMPTY_GROUPS, type GraphGroups } from "../model/groups";
import type { Camera, PositionMap } from "../model/graph-persistence";
import { GraphView } from "./GraphView";

type Loaded = Awaited<ReturnType<typeof loadGraph>>;
const NO_STORED: PositionsPref = { positions: {}, camera: null };

/** The graph page: the KB map on the SDK, refetched on graph.changed, with settings, positions and camera kept in the hub prefs. */
export function GraphPage() {
	const rt = useRuntime();
	const source = useMemo(() => createGraphSource<Loaded>({ load: () => loadGraph(rt.client), hub: rt.hub }), [rt]);
	useEffect(() => { source.start(); return () => source.stop(); }, [source]);
	const data = useSyncExternalStore(source.subscribe, source.get, source.get);
	const err = useSyncExternalStore(source.subscribe, source.error, source.error);

	const prefs = useMemo(() => createGraphPrefs(rt.client.prefs), [rt]);
	const [settings, setSettings] = useState<GraphRenderSettings>(DEFAULT_RENDER_SETTINGS);
	const [groups, setGroups] = useState<GraphGroups>(EMPTY_GROUPS);
	const [stored, setStored] = useState<PositionsPref | null>(null);
	useEffect(() => {
		let gone = false;
		void prefs.loadRenderSettings().then((s) => { if (!gone) setSettings(s); }, () => {});
		void prefs.loadGroups().then((g) => { if (!gone) setGroups(g); }, () => {});
		// Unreadable positions: lay out fresh. Nothing is written until the key reads (the cell retries the read before any write).
		void prefs.loadPositions().then((p) => { if (!gone) setStored(p); }, () => { if (!gone) setStored(NO_STORED); });
		return () => { gone = true; };
	}, [prefs]);

	const changeSettings = useCallback((update: (cur: GraphRenderSettings) => GraphRenderSettings) => {
		setSettings((cur) => update(cur));
		void prefs.changeRenderSettings(update);
	}, [prefs]);
	const commitPositions = useCallback((p: PositionMap) => { void prefs.commitPositions(p); }, [prefs]);
	const commitCamera = useCallback((c: Camera) => { void prefs.commitCamera(c); }, [prefs]);
	const open = useCallback((href: string) => { window.location.hash = href; }, []);

	// The shell gives a page no definite height (main scrolls): size to the viewport minus the phone tab bar (main pads 4rem + safe-bottom); the desktop sidebar sits beside main, so a full viewport.
	return (
		<section className="flex h-[calc(var(--dvh)-4rem-var(--safe-bottom))] min-h-0 w-full flex-col overflow-hidden md:h-app" aria-label="Graph">
			{data ? (
				<div className="min-h-0 flex-1">
					<GraphView graph={data.kb} settings={settings} changeSettings={changeSettings} groups={groups} stored={stored} commitPositions={commitPositions} commitCamera={commitCamera} onOpen={open} />
				</div>
			) : null}
			{!data && !err ? <p className="p-6 text-sm text-neutral-500">Loading the graph…</p> : null}
			{!data && err ? <p className="p-6 text-sm text-red-600 dark:text-red-400">The graph could not be loaded. It retries when the hub changes it.</p> : null}
		</section>
	);
}
