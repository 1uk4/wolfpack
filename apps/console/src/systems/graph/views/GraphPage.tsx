"use client";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRuntime } from "../../../shared/app/app";
import { createGraphSource } from "../api/source";
import { loadGraph } from "../api/load";
import { createGraphPrefs, type PositionsPref } from "../api/prefs";
import { EMPTY_GROUPS, type GraphGroups } from "../model/groups";
import type { Camera, PositionMap } from "../model/graph-persistence";
import type { GraphCanvasRenderer } from "./canvas/graph-canvas";
import { attachLiveOverlay, type LiveAttachment } from "./live-attach";
import { GraphFrame } from "./GraphFrame";
import { GraphView } from "./GraphView";
import { useRenderSettings } from "./use-render-settings";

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
	const { settings, changeSettings } = useRenderSettings(prefs);
	const [groups, setGroups] = useState<GraphGroups>(EMPTY_GROUPS);
	const [stored, setStored] = useState<PositionsPref | null>(null);
	useEffect(() => {
		let gone = false;
		void prefs.loadGroups().then((g) => { if (!gone) setGroups(g); }, () => {});
		// Unreadable positions: lay out fresh. Nothing is written until the key reads (the cell retries the read before any write).
		void prefs.loadPositions().then((p) => { if (!gone) setStored(p); }, () => { if (!gone) setStored(NO_STORED); });
		return () => { gone = true; };
	}, [prefs]);

	// The live overlay: attached while the map exists and the overlay setting is on, so pack.activity is subscribed exactly that long.
	const [renderer, setRenderer] = useState<GraphCanvasRenderer | null>(null);
	const latest = useRef({ data, settings, stored });
	latest.current = { data, settings, stored };
	const attachment = useRef<LiveAttachment | null>(null);
	const liveOn = settings.live.enabled;
	useEffect(() => {
		if (!renderer || !liveOn) return;
		const cur = latest.current;
		const a = attachLiveOverlay({
			renderer, hub: rt.hub, settings: cur.settings, privateView: cur.settings.privateView,
			wolves: cur.data?.wolves ?? [], threads: cur.data?.threads ?? [], stored: cur.stored?.positions ?? {},
			persist: (p) => { void prefs.commitPositions(p); },
			presence: () => rt.client.api.activity.presence(),
		});
		attachment.current = a;
		return () => { attachment.current = null; a.stop(); };
	}, [renderer, liveOn, rt.hub, rt.client, prefs]);
	useEffect(() => { attachment.current?.configure(settings, settings.privateView); }, [settings]);
	useEffect(() => { attachment.current?.roster(data?.wolves ?? [], data?.threads ?? []); }, [data]);

	const commitPositions = useCallback((p: PositionMap) => { void prefs.commitPositions(p); }, [prefs]);
	const commitCamera = useCallback((c: Camera) => { void prefs.commitCamera(c); }, [prefs]);
	const open = useCallback((href: string) => { window.location.hash = href; }, []);

	return (
		<GraphFrame>
			{data ? (
				<div className="min-h-0 flex-1">
					<GraphView graph={data.kb} settings={settings} changeSettings={changeSettings} groups={groups} stored={stored} commitPositions={commitPositions} commitCamera={commitCamera} onRenderer={setRenderer} onOpen={open} />
				</div>
			) : null}
			{!data && !err ? <p className="p-6 text-sm text-neutral-500">Loading the graph…</p> : null}
			{!data && err ? <p className="p-6 text-sm text-red-600 dark:text-red-400">The graph could not be loaded. It retries when the hub changes it.</p> : null}
		</GraphFrame>
	);
}
