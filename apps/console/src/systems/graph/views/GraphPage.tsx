"use client";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { GraphSlotHost } from "../../../shared/manifest";
import { useSlotViews } from "../../../shared/slots";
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
import { focusNode, focusParam } from "./focus-node";
import { useRenderSettings } from "./use-render-settings";

const subscribeHash = (fn: () => void) => { window.addEventListener("hashchange", fn); return () => window.removeEventListener("hashchange", fn); };
const FOCUS_RING_MS = 4000;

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

	// `?focus=<node id>` (Activity rows and its panel link here): centre and ring the node once the map holds it, once per link.
	const focus = useSyncExternalStore(subscribeHash, () => focusParam(window.location.hash), () => null);
	const focused = useRef<string | null>(null);
	const hasData = data !== null;
	useEffect(() => {
		if (focus === null) { focused.current = null; return; }
		if (!renderer || !hasData || focused.current === focus) return;
		// A beat for the first layout pass, so the node has a place to fly to.
		let ring: ReturnType<typeof setTimeout> | undefined;
		const t = setTimeout(() => {
			const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
			if (!focusNode(renderer, focus, !reduced)) return;
			focused.current = focus;
			ring = setTimeout(() => renderer.setOverlayHighlight(null), FOCUS_RING_MS);
		}, 250);
		return () => { clearTimeout(t); clearTimeout(ring); };
	}, [renderer, hasData, focus]);

	// What other systems contribute to the map (decision 0101): the host API is all they see of the graph.
	const overlayViews = useSlotViews(rt.client.prefs, "graph.overlay");
	const toolbarViews = useSlotViews(rt.client.prefs, "graph.toolbar");
	const wolfNames = useMemo(() => (data?.wolves ?? []).map((w) => w.name), [data]);
	const host = useMemo<GraphSlotHost>(() => ({
		settings: { live: { enabled: settings.live.enabled, memory: settings.live.memory }, privateView: settings.privateView },
		highlight: (h) => renderer?.setOverlayHighlight(h),
		flyTo: (ids, animate = true) => (renderer && ids.length > 0 ? renderer.focusOn(ids, 3, animate) : false),
		nodesOnMap: (ids) => (renderer ? renderer.nodesOnMap(ids) : new Set<string>()),
		wolves: wolfNames,
	}), [renderer, settings.live.enabled, settings.live.memory, settings.privateView, wolfNames]);
	const toolbar: ReactNode = toolbarViews.length > 0 ? toolbarViews.map((V, i) => <V key={i} host={host} />) : null;

	const commitPositions = useCallback((p: PositionMap) => { void prefs.commitPositions(p); }, [prefs]);
	const commitCamera = useCallback((c: Camera) => { void prefs.commitCamera(c); }, [prefs]);
	const open = useCallback((href: string) => { window.location.hash = href; }, []);

	return (
		<GraphFrame>
			{data ? (
				<div className="relative min-h-0 flex-1">
					<GraphView graph={data.kb} settings={settings} changeSettings={changeSettings} groups={groups} stored={stored} commitPositions={commitPositions} commitCamera={commitCamera} onRenderer={setRenderer} onOpen={open} toolbar={toolbar} />
					{overlayViews.length > 0 && (
						<div className="pointer-events-none absolute inset-0 z-[6]">
							{overlayViews.map((V, i) => <V key={i} host={host} />)}
						</div>
					)}
				</div>
			) : null}
			{!data && !err ? <p className="p-6 text-sm text-neutral-500">Loading the graph…</p> : null}
			{!data && err ? <p className="p-6 text-sm text-red-600 dark:text-red-400">The graph could not be loaded. It retries when the hub changes it.</p> : null}
		</GraphFrame>
	);
}
