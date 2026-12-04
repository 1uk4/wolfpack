"use client";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { GraphSlotHost } from "../../../shared/manifest";
import { useSlotViews } from "../../../shared/slots";
import { useRuntime } from "../../../shared/app/app";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import { createGraphPrefs, type PositionsPref } from "../api";
import { useGraph, usePresenceReader } from "../hooks";
import { EMPTY_GROUPS, type GraphGroups } from "../model/groups";
import type { Camera, PositionMap } from "../model/graph-persistence";
import type { GraphCanvasRenderer } from "./canvas/graph-canvas";
import { attachLiveOverlay, type LiveAttachment } from "./live-attach";
import { GraphFrame } from "./GraphFrame";
import { EmptyState, ErrorState, LoadingState } from "../../../shared/ui/states";
import { GraphView } from "./GraphView";
import { focusNode, focusParam } from "./focus-node";
import { useRenderSettings } from "./use-render-settings";

const FOCUS_RING_MS = 4000;
const MISSING_NOTICE_MS = 4000;

/** No wolf can read the knowledge base right now: the page says so in an empty state, not as a failure. */
function isKbUnavailable(e: { code: string; status?: number }): boolean {
	return e.code === "unavailable" || e.code === "machine_offline" || e.status === 503;
}

const NO_STORED: PositionsPref = { positions: {}, camera: null };

/** The graph page: the KB map on the SDK, refetched on graph.changed, with settings, positions and camera kept in the hub prefs. */
export function GraphPage() {
	const rt = useRuntime();
	const map = useGraph();
	const data = map.data ?? null;
	const err = data === null && map.error !== null ? map.error : null;
	const readPresence = usePresenceReader();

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
			presence: readPresence,
		});
		attachment.current = a;
		return () => { attachment.current = null; a.stop(); };
	}, [renderer, liveOn, rt.hub, readPresence, prefs]);
	useEffect(() => { attachment.current?.configure(settings, settings.privateView); }, [settings]);
	useEffect(() => { attachment.current?.roster(data?.wolves ?? [], data?.threads ?? []); }, [data]);

	// `?focus=<node id>` (Activity rows and its panel link here): centre and ring the node once the map holds it, once per link.
	const focus = focusParam(`#?${useHashQuery().toString()}`);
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

	// A link to a node the map does not hold: say so for a few seconds, and drop the parameter from the address.
	const [missing, setMissing] = useState(false);
	const nodeIds = data?.kb.nodes;
	const missed = useRef<string | null>(null);
	useEffect(() => {
		if (focus === null || !nodeIds || map.isFetching) { if (focus === null) missed.current = null; return; }
		if (missed.current === focus || nodeIds.some((n) => n.id === focus)) return;
		missed.current = focus;
		setMissing(true);
		if (typeof window.history?.replaceState === "function") window.history.replaceState(null, "", "#/graph");
		else window.location.hash = "#/graph";
	}, [focus, nodeIds, map.isFetching]);
	useEffect(() => {
		if (!missing) return;
		const t = setTimeout(() => setMissing(false), MISSING_NOTICE_MS);
		return () => clearTimeout(t);
	}, [missing]);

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
	const open = useCallback((href: string) => { goTo(href); }, []);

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
			{!data && !err ? <LoadingState label="Loading the knowledge graph…" /> : null}
			{!data && err && isKbUnavailable(err) ? <EmptyState title="Knowledge graph unavailable" hint={err.message} /> : null}
			{!data && err && !isKbUnavailable(err) ? <ErrorState message="Couldn't load the knowledge graph" onRetry={() => { void map.refresh(); }} /> : null}
			{missing ? <div role="status" className="absolute left-1/2 top-16 z-20 -translate-x-1/2 rounded-xl border border-border bg-card px-3 py-2 text-xs text-foreground shadow-lg">That item isn't in the graph.</div> : null}
			{data && map.error ? (
				<div className="absolute bottom-3 left-3 z-20 flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-xs text-muted-foreground shadow-lg">
					<span>Couldn't refresh the graph: {map.error.message}</span>
					<button type="button" onClick={() => { void map.refresh(); }} className="min-h-11 min-w-11 rounded-md border border-border px-3 hover:bg-accent">Retry</button>
				</div>
			) : null}
		</GraphFrame>
	);
}
