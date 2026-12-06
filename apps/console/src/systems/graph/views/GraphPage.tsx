"use client";
import { motionEnabled } from "../../../shared/ui/motion";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { GraphSlotHost } from "../../../shared/manifest";
import { useSlotViews } from "../../../shared/slots";
import { useRuntime } from "../../../shared/app/app";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import type { PositionsPref } from "../api";
import { graphPrefsFor, useGraph, useGraphGroups, usePresenceReader } from "../hooks";
import type { Camera, PositionMap } from "../model/graph-persistence";
import type { GraphCanvasRenderer } from "./canvas/graph-canvas";
import { threadHref } from "../../../shared/graph-bridge";
import { LiveCard, type ShownCard } from "./LiveCard";
import { attachLiveOverlay, type LiveAttachment } from "./live-attach";
import { GraphFrame } from "./GraphFrame";
import { EmptyState, ErrorState, LoadingState } from "../../../shared/ui/states";
import { GraphView } from "./GraphView";
import { focusNode, focusParam } from "./focus-node";
import { FOCUS_THREAD_EVENT, parseFocusThread, type FocusThreadRef } from "../model/live/focus-thread";
import { LiveErrorBoundary } from "./LiveErrorBoundary";
import { useAttachedThread } from "../../../shared/chat-bar/attached-thread";
import { talkToWolf } from "../model/live/live-talk";
import { kbdEventForAction } from "../../../shared/graph-bridge";
import { useRenderSettings } from "./use-render-settings";
import { usePanelViews } from "../../../shared/panels";
import { KnowledgeDock } from "./KnowledgeDock";
import { useIsWide } from "../../../shared/ui/use-media";
import { IconButton } from "../../../shared/ui/button";
import { PanelRightOpen } from "lucide-react";

const FOCUS_RING_MS = 4000;
const MISSING_NOTICE_MS = 4000;
/** Window focus and a resync read the map again after this quiet gap. */
const REFETCH_DEBOUNCE_MS = 500;
/** A thread's node may not be on the map yet (or the canvas not sized): the camera move is tried this often for this long. */
const THREAD_TRY_MS = 16;
const THREAD_TRIES = 240;

/** No wolf can read the knowledge base right now: the page says so in an empty state, not as a failure. */
function isKbUnavailable(e: { code: string; status?: number }): boolean {
	return e.code === "unavailable" || e.code === "machine_offline" || e.status === 503;
}

/** Drops a link parameter from the address. replaceState fires no hashchange, so the hash-query readers are told by hand. */
function dropParam(): void {
	if (typeof window.history?.replaceState === "function") {
		window.history.replaceState(null, "", "#/kb");
		window.dispatchEvent(new window.Event("hashchange"));
	} else window.location.hash = "#/kb";
}

const NO_STORED: PositionsPref = { positions: {}, camera: null };

/** The graph page: the KB map on the SDK, refetched on graph.changed, with settings, positions and camera kept in the hub prefs. */
export function GraphPage() {
	const rt = useRuntime();
	const map = useGraph();
	const data = map.data ?? null;
	const err = data === null && map.error !== null ? map.error : null;
	const readPresence = usePresenceReader();

	const prefs = useMemo(() => graphPrefsFor(rt.client), [rt]);
	const { settings, changeSettings } = useRenderSettings(prefs);
	const { groups, changeGroups } = useGraphGroups();
	const [stored, setStored] = useState<PositionsPref | null>(null);
	useEffect(() => {
		let gone = false;
		// Unreadable positions: lay out fresh. Nothing is written until the key reads (the cell retries the read before any write).
		void prefs.loadPositions().then((p) => { if (!gone) setStored(p); }, () => { if (!gone) setStored(NO_STORED); });
		return () => { gone = true; };
	}, [prefs]);

	// The live overlay: attached while the map exists and the overlay setting is on, so pack.activity is subscribed exactly that long.
	const [renderer, setRenderer] = useState<GraphCanvasRenderer | null>(null);
	const latest = useRef({ data, settings, stored });
	const attached = useAttachedThread();
	const attachedRef = useRef(attached);
	attachedRef.current = attached;
	latest.current = { data, settings, stored };
	const attachment = useRef<LiveAttachment | null>(null);
	const [card, setCard] = useState<ShownCard | null>(null);
	const liveOn = settings.live.enabled;
	useEffect(() => {
		if (!renderer || !liveOn) return;
		const cur = latest.current;
		const a = attachLiveOverlay({
			renderer, hub: rt.hub, settings: cur.settings, privateView: cur.settings.privateView,
			wolves: cur.data?.wolves ?? [], threads: cur.data?.threads ?? [], stored: cur.stored?.positions ?? {},
			persist: (p) => { void prefs.commitPositions(p); },
			presence: readPresence,
			onCard: setCard,
			onOpenThread: (wolf, id) => goTo(threadHref(wolf, id)),
			onAnswer: (wolf, id) => { const a = attachedRef.current; if (a) a.attach({ wolf, threadId: id }); else goTo(threadHref(wolf, id)); },
			onTalk: (wolf) => {
				const a = attachedRef.current;
				return talkToWolf(wolf, { threads: a?.threads, attach: a ? (r) => a.attach(r) : undefined, focusComposer: () => window.dispatchEvent(new CustomEvent(kbdEventForAction("focus-chat-bar"))), navigate: (h) => goTo(h) }) !== "none";
			},
		});
		attachment.current = a;
		return () => { attachment.current = null; a.stop(); setCard(null); };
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
			const reduced = !motionEnabled();
			if (!focusNode(renderer, focus, !reduced)) return;
			focused.current = focus;
			ring = setTimeout(() => renderer.setOverlayHighlight(null), FOCUS_RING_MS);
		}, 250);
		return () => { clearTimeout(t); clearTimeout(ring); };
	}, [renderer, hasData, focus]);

	// Coming back to the window reads the map again (debounced); the map is otherwise kept fresh by graph.changed.
	// React Query's refetch cancels a read in flight and starts again, so the focus read is skipped while one runs (a graph.changed read or an earlier focus read already answers it).
	const refreshRef = useRef(() => Promise.resolve());
	refreshRef.current = () => (map.isFetching ? Promise.resolve() : map.refresh());
	useEffect(() => {
		let t: ReturnType<typeof setTimeout> | undefined;
		const onFocus = () => { clearTimeout(t); t = setTimeout(() => { void refreshRef.current(); }, REFETCH_DEBOUNCE_MS); };
		window.addEventListener("focus", onFocus);
		return () => { clearTimeout(t); window.removeEventListener("focus", onFocus); };
	}, []);

	// A thread to fly to: `?focusThread=<wolf>/<thread>` (cleared once it has flown) or the chat bar's window event.
	const [threadRef, setThreadRef] = useState<FocusThreadRef | null>(null);
	const threadParam = useHashQuery().get("focusThread");
	const [missing, setMissing] = useState(false);
	useEffect(() => {
		const ref = parseFocusThread(threadParam);
		if (ref) setThreadRef(ref);
	}, [threadParam]);
	useEffect(() => {
		const on = (e: Event) => {
			const d = (e as CustomEvent<FocusThreadRef | undefined>).detail;
			if (d?.wolf && d.threadId) setThreadRef({ wolf: d.wolf, threadId: d.threadId });
		};
		window.addEventListener(FOCUS_THREAD_EVENT, on);
		return () => window.removeEventListener(FOCUS_THREAD_EVENT, on);
	}, []);
	useEffect(() => {
		if (!threadRef || !renderer) return;
		let tries = 0;
		let t: ReturnType<typeof setTimeout> | undefined;
		const reduced = !motionEnabled();
		const attempt = () => {
			const id = attachment.current?.threadNode(threadRef, (n) => renderer.nodesOnMap([n]).has(n)) ?? null;
			if (id && renderer.focusOn([id], 3, !reduced)) {
				setThreadRef(null);
				if (threadParam !== null) dropParam();
				return;
			}
			if (++tries >= THREAD_TRIES) {
				// The node never showed: say so like a missing `?focus=` node does, and drop the parameter.
				setThreadRef(null);
				setMissing(true);
				if (threadParam !== null) dropParam();
				return;
			}
			t = setTimeout(attempt, THREAD_TRY_MS);
		};
		attempt();
		return () => clearTimeout(t);
	}, [threadRef, renderer, threadParam]);

	// A link to a node the map does not hold: say so for a few seconds, and drop the parameter from the address.
	const nodeIds = data?.kb.nodes;
	const missed = useRef<string | null>(null);
	useEffect(() => {
		if (focus === null || !nodeIds || map.isFetching) { if (focus === null) missed.current = null; return; }
		if (missed.current === focus || nodeIds.some((n) => n.id === focus)) return;
		missed.current = focus;
		setMissing(true);
		dropParam();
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
		highlight: (h) => {
			attachment.current?.setKbFocus(h && (h.topicId || h.curator) ? { topicId: h.topicId, curator: h.curator } : null);
			renderer?.setOverlayHighlight(h && (h.wolf || h.target || h.nodeId) ? h : null);
		},
		flyTo: (ids, animate = true) => (renderer && ids.length > 0 ? renderer.focusOn(ids, 3, animate) : false),
		nodesOnMap: (ids) => (renderer ? renderer.nodesOnMap(ids) : new Set<string>()),
		wolves: wolfNames,
	}), [renderer, settings.live.enabled, settings.live.memory, settings.privateView, wolfNames]);
	const toolbar: ReactNode = toolbarViews.length > 0 ? toolbarViews.map((V, i) => <V key={i} host={host} />) : null;

	const commitPositions = useCallback((p: PositionMap) => { void prefs.commitPositions(p); }, [prefs]);
	const commitCamera = useCallback((c: Camera) => { void prefs.commitCamera(c); }, [prefs]);
	const open = useCallback((href: string) => { goTo(href); }, []);

	// The docked panel (Knowledge, Memory, Activity): open by default from md up, closable, reopened with a header button.
	const panelViews = usePanelViews(rt.client.prefs, "knowledge");
	const wide = useIsWide();
	const [userOpen, setUserOpen] = useState<boolean | null>(null);
	const panelOpen = userOpen ?? wide;
	const [selected, setSelected] = useState<string | null>(null);
	const pick = useCallback((id: string | null) => { setSelected(id); if (id) setUserOpen(true); }, []);
	const focusFromPanel = useCallback((id: string) => {
		const next = id === "" ? null : id;
		setSelected(next);
		if (next) renderer?.focusOn([next], 3, motionEnabled());
	}, [renderer]);

	return (
		<GraphFrame>
			<div className="flex min-h-0 flex-1">
			<div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
			{data ? (
				<div className="relative min-h-0 flex-1">
				<LiveCard shown={card && liveOn ? card : null} onClose={() => { attachment.current?.closeCard(); setCard(null); }} onAction={(c) => { attachment.current?.runAction(c); attachment.current?.closeCard(); setCard(null); }} />
					<GraphView graph={data.kb} settings={settings} changeSettings={changeSettings} groups={groups} changeGroups={changeGroups} stored={stored} commitPositions={commitPositions} commitCamera={commitCamera} onRenderer={setRenderer} onOpen={open} toolbar={toolbar} docked selectedId={selected} onSelect={pick} />
					{overlayViews.length > 0 && (
						<div className="pointer-events-none absolute inset-0 z-[6]">
							<LiveErrorBoundary>{overlayViews.map((V, i) => <V key={i} host={host} />)}</LiveErrorBoundary>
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
			{!panelOpen && panelViews.length > 0 ? (
				<div className="absolute right-3 top-3 z-10"><IconButton label="Open the Knowledge panel" title="Open the Knowledge panel" onClick={() => setUserOpen(true)}><PanelRightOpen /></IconButton></div>
			) : null}
			</div>
			<KnowledgeDock views={panelViews} open={panelOpen} onClose={() => setUserOpen(false)} focusNode={selected} onFocusNode={focusFromPanel} />
			</div>
		</GraphFrame>
	);
}
