"use client";

/**
 * The knowledge-graph canvas view: the original Knowledge map, repurposed
 * for the KB graph the librarian serves.
 *
 * The renderer (./graph-canvas.ts) is a dumb draw function over plain data
 * with ONE requestAnimationFrame loop and a dirty flag; this component's job
 * is everything AROUND drawing: turn the KbGraph payload into canvas data
 * (src/core/graph/kb-graph-model.ts — domain colours, node styles, glow groups),
 * give every node a position (stored positions, then the shared d3-force
 * layout for the rest), resolve theme colours to hex, filter via the search
 * box, and own the docked detail pane / settings panel.
 *
 * Data comes IN: graph-home.tsx fetches the payload (and re-fetches on layer
 * toggles); a new payload for the same renderer keeps every position the
 * renderer already has and the camera where the user left it.
 *
 * Positions are keyed by node id and live in the console's own store
 * (/api/graph/positions); the camera is per-device (localStorage). The
 * settings (sizes, regions, physics, view toggles) are server-persisted by
 * the owner (use-graph-settings.ts). The KB is never written.
 *
 * Programmatic focus: `focusNode(id)` (also reachable as
 * `controllerRef.current.focusNode`) frames a node and opens its pane — the
 * `/?focus=<nodeId>` URL param goes through it.
 */

import type { DepRouteSelection, ThreadsByWolf } from "@/src/core";
import { reconcileCursor, rawWorkId, routeForNode, pickOwnerWolf, threadForWorkNode, toRouteSelection } from "@/src/core";
import { startCursor, type RouteCursor } from "@/src/core";
import type { RouteNavModel } from "./graph-route-nav.tsx";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { EyeOffIcon, HomeIcon, SearchIcon, WaypointsIcon } from "lucide-react";
import {
	GRAPH_CAMERA_KEY,
	describeNode,
	parseCamera,
	resolvePositions,
	sanitizePositions,
	toCanvasData,
	visibleNodeIds,
	type KbGraph,
	type GraphRenderSettings,
	type Position,
} from "@/src/core";
import { GraphCanvasRenderer } from "./graph-canvas.ts";
import { LiveGraphLayer } from "./live/live-layer";
import { ActivityFeed } from "./live/activity-feed";
import { ActivityToggle } from "./live/activity-toggle";
import { useActivityPanel } from "./live/activity-panel-store";
import { useWide } from "@/components/chat-bar/chat-bar";
import { liveSettingsOf } from "./live/live-overlay";
import { LiveErrorBoundary } from "./live/live-error-boundary";
import { GraphPane } from "./graph-pane.tsx";
import { GraphSettingsControl } from "./graph-settings-panel.tsx";
import { useGraphGroups } from "./use-graph-groups";
import type { GraphGroups } from "@/src/core";
import { useWorkReader } from "../work/work-reader.tsx";
import { Hint } from "@/components/ui/hint";
import { dataStore, entryIdOfNode } from "@/src/core";
import { useAttachedThread } from "@/components/chat-bar/attached-thread";
import { useOpenView, type OpenViewFn } from "@/components/viewer/viewer-context";
import { GraphSearch, type SearchRow } from "./graph-search";
import { fetchKbGraph } from "@/components/kb/kb-client";
import type { KbGraphNode } from "@/src/core";

/** What a click on a map node does: ANY work node (collapsed features included) only opens the reader; the graph's selection,
 *  route, camera and pane are untouched. Anything else (KB entries, the factory...) selects into the side pane. */
export function nodeClickAction(nodeId: string): { kind: "open-work"; id: string } | { kind: "select" } {
	const raw = rawWorkId(nodeId);
	return raw ? { kind: "open-work", id: raw } : { kind: "select" };
}

/** A feature or task node also attaches the floating chat to its feature's thread (no navigation); true when it did. With no thread the chat stays. */
export function attachWorkNodeThread(
	graph: Pick<KbGraph, "nodes" | "edges">,
	nodeId: string,
	threads: ThreadsByWolf,
	attach: (ref: { wolf: string; threadId: string }) => void,
	preferWolf?: string | null,
): boolean {
	const t = threadForWorkNode(graph, nodeId, threads, preferWolf);
	if (!t) return false;
	attach(t);
	return true;
}

/** A click on a KB entry node opens the entry in the page viewer (true); any other node, or no viewer host, is not handled (false). */
export function openNodeInViewer(nodeId: string, open: OpenViewFn | null): boolean {
	const id = entryIdOfNode(nodeId);
	if (!id || !open || !open.canOpen("kb")) return false;
	return open({ kind: "kb", id });
}

/** The default node look when a node carries no colour of its own. */
const NODE_COLOR_TOKEN = "--primary";
/** The controls container leaves this much room on its left for the sidebar handle (graph-home.tsx draws it at the left edge, with the KB label beside it), so the two never overlap. A literal class: Tailwind only sees whole strings. */
// Fit and Settings hit area (before:-inset-[5px]): 36px border-box = 34px padding box; +5px a side = 44px.
const CHROME_LEFT_GUTTER = "left-[5rem]";

type RenderSettings = GraphRenderSettings;

// ---- Color helpers (canvas wants hex, not oklch) ---------------------------

/** Resolve a CSS variable (oklch in this app) to #rrggbb via the canvas. */
function cssColorToHex(css: string): string {
	const canvas = document.createElement("canvas");
	canvas.width = 1;
	canvas.height = 1;
	const ctx = canvas.getContext("2d");
	if (!ctx) return "#888888";
	ctx.fillStyle = css;
	ctx.fillRect(0, 0, 1, 1);
	const { data } = ctx.getImageData(0, 0, 1, 1);
	return `#${[data[0]!, data[1]!, data[2]!].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

function tokenHex(cssVar: string): string {
	const value = getComputedStyle(document.documentElement).getPropertyValue(cssVar).trim();
	return value ? cssColorToHex(value) : "#888888";
}

// ---- The controller handed to the owner ------------------------------------

/** What graph-home (and later the Live-activity task) can reach through
 *  `controllerRef`. Valid while the canvas is mounted (null otherwise). */
export interface GraphViewController {
	/** The canvas renderer instance (pulse/animation APIs live there). */
	renderer: () => GraphCanvasRenderer | null;
	/** Frame a node and open its card. False when it isn't in the graph. */
	focusNode: (nodeId: string) => boolean;
}

interface Selection {
	id: string;
}

// ---- Chrome ---------------------------------------------------------------

/** The top-chrome actions row's body: the search box (only when there are
 *  nodes to search — dead controls are lies) and the settings gear (always:
 *  the view toggles and the domain filter are how an empty view gets
 *  un-emptied). Exported pure for the SSR pins. */
export function GraphChromeRow({
	isEmpty,
	query,
	onQuery,
	noMatch,
	searchInputRef,
	settings,
	changeSettings,
	domains = [],
	groups,
	changeGroups,
	onHome,
	searchNodes = [],
	extraNodes,
	onPick = () => {},
}: {
	/** The nodes on the canvas, and searchable nodes that are not (archived work). */
	searchNodes?: readonly KbGraphNode[];
	extraNodes?: readonly KbGraphNode[];
	onPick?: (row: SearchRow) => void;
	isEmpty: boolean;
	/** Recentre and fit the whole graph. */
	onHome?: () => void;
	query: string;
	onQuery: (v: string) => void;
	/** The search panel's "No matching nodes." note (computed by the
	 *  wrapper — it owns visibleIds + the graph). */
	noMatch: boolean;
	searchInputRef: React.RefObject<HTMLInputElement | null>;
	settings: GraphRenderSettings;
	changeSettings: (update: (cur: RenderSettings) => RenderSettings) => void;
	domains?: KbGraph["domains"];
	/** Visual domain groups and their editor (work-wolfpack-FnzgC6g); absent = no Groups section. */
	groups?: GraphGroups;
	changeGroups?: (update: (cur: GraphGroups) => GraphGroups) => void;
}) {
	// On a phone the open Activity sheet covers the bottom corner: the corner buttons step aside (the sheet has its own close).
	const wide = useWide();
	const sheetOpen = !wide && useActivityPanel().open;
	return (
		<>
			{!isEmpty && (
				// On a phone the box is an icon; no blur on the wrapper there (backdrop-filter would trap the fixed sheet).
				<div className={wide ? "graph-chrome-fade-in w-56 min-w-0 shrink rounded-xl border bg-card/85 px-1 py-[3px] shadow-lg backdrop-blur" : "graph-chrome-fade-in"}>
					<Hint
						// ⌘F focuses node search (surface-scoped registry action).
						label="Search nodes"
						action="find"
						side="bottom"
					>
						<GraphSearch query={query} onQuery={onQuery} nodes={searchNodes} extraNodes={extraNodes} onPick={onPick} inputRef={searchInputRef} narrow={!wide} />
					</Hint>
					{noMatch && <div className="px-1.5 pt-1 text-[11px] text-muted-foreground">No matching nodes.</div>}
				</div>
			)}
			<div className={`graph-chrome-fade-in pointer-events-auto absolute bottom-0 right-0 flex shrink-0 items-center gap-2 ${sheetOpen ? "hidden" : ""}`}>
				{!isEmpty && liveSettingsOf(settings).enabled && <ActivityToggle />}
				{!isEmpty && onHome && (
					<Hint label="Fit graph in view" side="top">
						<button
							type="button"
							onClick={onHome}
							aria-label="Fit graph in view"
							className="relative flex size-9 items-center justify-center rounded-xl border bg-card/85 shadow-lg backdrop-blur transition-colors before:absolute before:-inset-[5px] before:content-[''] hover:bg-accent"
						>
							<HomeIcon className="size-4" />
						</button>
					</Hint>
				)}
				<Hint label="Private" side="top">
					<button
						type="button"
						aria-label="Private"
						aria-pressed={settings.privateView}
						onClick={() => changeSettings((cur) => ({ ...cur, privateView: !cur.privateView }))}
						className={`relative flex size-9 items-center justify-center rounded-xl border bg-card/85 shadow-lg backdrop-blur transition-colors before:absolute before:-inset-[5px] before:content-[''] hover:bg-accent ${
							settings.privateView ? "border-primary text-primary" : "text-muted-foreground hover:text-foreground"
						}`}
					>
						<EyeOffIcon className="size-4" />
					</button>
				</Hint>
				<GraphSettingsControl settings={settings} changeSettings={changeSettings} domains={domains} groups={groups} changeGroups={changeGroups} />
			</div>
		</>
	);
}

// ---- Component ------------------------------------------------------------

export function GraphView({
	graph,
	settings,
	changeSettings,
	focusId = null,
	onFocusHandled,
	controllerRef,
	route = null,
	embedded = false,
}: {
	graph: KbGraph;
	settings: GraphRenderSettings;
	changeSettings: (update: (cur: RenderSettings) => RenderSettings) => void;
	/** A node to frame + open once the canvas has it (the `/?focus=` param).
	 *  `onFocusHandled` fires once it has been acted on. */
	focusId?: string | null;
	onFocusHandled?: (nodeId: string) => void;
	controllerRef?: React.MutableRefObject<GraphViewController | null>;
	/** An externally supplied route; the selected node's own route wins. */
	route?: DepRouteSelection | null;
	/** A panel inside another page (KB activity), not the page itself: fits to its own container, leaves the saved camera alone, keeps clear of the phone back button. */
	embedded?: boolean;
}) {
	const containerRef = useRef<HTMLDivElement | null>(null);
	const canvasRef = useRef<HTMLCanvasElement | null>(null);
	const rendererRef = useRef<GraphCanvasRenderer | null>(null);
	/** The same renderer as state, so the live layer (a child) attaches once it exists. */
	const [liveRenderer, setLiveRenderer] = useState<GraphCanvasRenderer | null>(null);
	const [selected, setSelected] = useState<Selection | null>(null);
	const graphRef = useRef(graph);
	graphRef.current = graph;
	const router = useRouter();
	const reader = useWorkReader();
	const openWorkRef = useRef(reader.open);
	openWorkRef.current = reader.open;
	// Private view: a node click shows the redacted card, never the reader or viewer with the real page.
	const privateRef = useRef(settings.privateView);
	privateRef.current = settings.privateView;
	const attachApi = useAttachedThread();
	const attachApiRef = useRef(attachApi);
	attachApiRef.current = attachApi;
	const openView = useOpenView();
	const openViewRef = useRef(openView);
	openViewRef.current = openView;

	// Search: the query text; ⌘F (shortcut wave C) focuses it — the find
	// event is surface-scoped, dispatched as wolfpack:kbd-find (only this page
	// listens).
	const [query, setQuery] = useState("");
	const searchInputRef = useRef<HTMLInputElement>(null);
	useEffect(() => {
		const onFind = () => searchInputRef.current?.focus();
		window.addEventListener("wolfpack:kbd-find", onFind);
		return () => window.removeEventListener("wolfpack:kbd-find", onFind);
	}, []);

	const groupState = useGraphGroups();
	const canvasData = useMemo(() => toCanvasData(graph, { groupBy: settings.groupBy, groups: groupState.groups }), [graph, settings.groupBy, groupState.groups]);
	const visibleIds = useMemo(() => visibleNodeIds(graph.nodes, query), [graph, query]);
	const isEmpty = graph.nodes.length === 0;

	// The stored positions (the console's own store), loaded once. The
	// first data feed waits for them so a restart reopens the layout as it
	// was left.
	const storedRef = useRef<Map<string, Position>>(new Map());
	const [storedLoaded, setStoredLoaded] = useState(false);
	useEffect(() => {
		let cancelled = false;
		dataStore
			.load<unknown>("/api/graph/positions", { maxAgeMs: 60_000 })
			.then((raw) => {
				if (cancelled || raw === null) return;
				storedRef.current = new Map(Object.entries(sanitizePositions(raw)));
			})
			.catch(() => {
				// unreachable → lay out fresh, nothing remembered
			})
			.finally(() => {
				if (!cancelled) setStoredLoaded(true);
			});
		return () => {
			cancelled = true;
		};
	}, []);

	const commitPositions = (positions: Record<string, Position>) => {
		void fetch("/api/graph/positions", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(positions),
		})
			.then(() => dataStore.invalidate("/api/graph/positions"))
			.catch((err) => console.error("[graph] positions commit failed", err));
	};

	// Construct the renderer once the canvas exists; destroy when it goes
	// away (the empty placeholder replaces it). The callbacks are created
	// once and read through refs, so they never go stale.
	useEffect(() => {
		if (isEmpty) return;
		const canvas = canvasRef.current;
		if (!canvas) return;
		// Persisted camera: the graph reopens exactly where the user left it
		// (zoom AND pan, per-device in localStorage). Absent or corrupt →
		// null → the renderer fits on first open.
		let initialCamera: { k: number; x: number; y: number } | null = null;
		if (!embedded)
		try {
			initialCamera = parseCamera(localStorage.getItem(GRAPH_CAMERA_KEY));
		} catch {
			// storage blocked → treat as absent
		}
		// Debounced camera writes: a pan emits hundreds of transforms per
		// second; one trailing write per quiet spell is plenty.
		let cameraTimer: ReturnType<typeof setTimeout> | null = null;
		let lastCamera: { k: number; x: number; y: number } | null = null;
		const writeCamera = (t: { k: number; x: number; y: number }) => {
			if (embedded) return; // the /graph page owns the saved camera
			try {
				localStorage.setItem(GRAPH_CAMERA_KEY, JSON.stringify(t));
			} catch {
				// Storage full/blocked: camera persistence is best-effort.
			}
		};
		const persistCamera = (t: { k: number; x: number; y: number }) => {
			lastCamera = t;
			if (cameraTimer) clearTimeout(cameraTimer);
			cameraTimer = setTimeout(() => {
				cameraTimer = null;
				writeCamera(t);
			}, 250);
		};
		const renderer = new GraphCanvasRenderer(
			canvas,
			{
				onSelect: (nodeId) => {
					const act = nodeClickAction(nodeId);
					if (privateRef.current) setSelected({ id: nodeId });
					else if (act.kind === "open-work") {
						openWorkRef.current(act.id); // the reader: no selection, route or camera change
						const chat = attachApiRef.current;
						if (chat) attachWorkNodeThread(graphRef.current, nodeId, chat.threads, chat.attach, pickOwnerWolf(chat.wolves)); // and the floating chat follows the feature
					}
					else if (!openNodeInViewer(nodeId, openViewRef.current)) setSelected({ id: nodeId });
				},
				onStageClick: () => setSelected(null),
				// (Debounced) remember where the camera stands.
				onCameraMove: persistCamera,
				// Live physics settled: remember the new rest state. The store
				// merges the batch, so ids hidden by a layer toggle are kept.
				onCommit: (positions) => {
					for (const [id, p] of Object.entries(positions)) storedRef.current.set(id, p);
					commitPositions(positions);
				},
			},
			initialCamera,
		);
		rendererRef.current = renderer;
		if (embedded) renderer.setAutoFit(true);
		setLiveRenderer(renderer);
		return () => {
			rendererRef.current = null;
			setLiveRenderer(null);
			// Flush a pending camera write so an unmount <250ms after a move
			// still persists the user's last standpoint.
			if (cameraTimer && lastCamera) {
				clearTimeout(cameraTimer);
				cameraTimer = null;
				writeCamera(lastCamera);
			}
			renderer.destroy();
		};
		// `embedded` is fixed for a mounted view (a panel inside another page vs /graph); listing it only satisfies the lint.
	}, [isEmpty, embedded]);

	// Feed #1 — data: nodes (with positions + styles), edges, glow groups,
	// resolved colours. A new payload keeps every position the renderer
	// already has (including unsaved drags), then the stored ones; only
	// brand-new nodes are laid out (and remembered).
	useEffect(() => {
		const renderer = rendererRef.current;
		if (!renderer || isEmpty || !storedLoaded) return;
		const known = renderer.positions();
		for (const [id, p] of storedRef.current) if (!known.has(id)) known.set(id, p);
		const { positions, added } = resolvePositions(canvasData.nodes, canvasData.edges, known, { clusters: canvasData.clusters, groups: canvasData.groups, depSprings: { edges: canvasData.depSprings }, linkLengths: canvasData.linkLengths });
		if (added.length > 0) {
			const batch: Record<string, Position> = {};
			for (const id of added) {
				const p = positions.get(id)!;
				storedRef.current.set(id, p);
				batch[id] = p;
			}
			commitPositions(batch);
		}
		renderer.setData({
			nodes: canvasData.nodes.map((n) => ({ ...n, x: positions.get(n.id)!.x, y: positions.get(n.id)!.y })),
			edges: canvasData.edges,
			depEdges: canvasData.depEdges,
			depSprings: canvasData.depSprings,
			linkLengths: canvasData.linkLengths,
			clusters: canvasData.clusters,
			subClusters: canvasData.subClusters,
			groups: canvasData.groups,
			depths: canvasData.depths,
			colors: {
				node: tokenHex(NODE_COLOR_TOKEN),
				edge: tokenHex("--ring"),
				label: tokenHex("--muted-foreground"),
				hoverText: tokenHex("--foreground"),
			},
			// Match the app typography (Geist via the body's stack).
			fontFamily: getComputedStyle(document.body).fontFamily,
		});
	}, [canvasData, isEmpty, storedLoaded]);

	// The selected work item's route (the Factory, entries etc. have none) and
	// the card's cursor on it. The cursor restarts at the first unfinished
	// step whenever the route is recomputed; clearing the selection clears both.
	const selectedId = selected?.id ?? null;
	const selectedRoute = useMemo(() => (selectedId ? routeForNode(graph, selectedId) : null), [graph, selectedId]);
	// Keyed by the selected id: a refetch recomputes the route but the cursor
	// stays on its node (reconcileCursor); a new selection starts fresh.
	const [cursorState, setCursorState] = useState<{ id: string; cursor: RouteCursor } | null>(null);
	const cursor: RouteCursor | null = selectedRoute
		? reconcileCursor(selectedRoute, cursorState?.id === selectedId ? cursorState.cursor : null)
		: null;
	const cursorRef = useRef<RouteCursor | null>(null);
	cursorRef.current = cursor;
	useEffect(() => {
		// Pin the effective cursor so later payloads reconcile against it.
		if (selectedId && cursor && (cursorState?.id !== selectedId || cursorState.cursor.node !== cursor.node)) setCursorState({ id: selectedId, cursor });
	}, [selectedId, cursor, cursorState]);
	const routeSelection = useMemo(() => {
		if (!selectedRoute) return null;
		const node = graph.nodes.find((n) => n.id === selectedId);
		return toRouteSelection(selectedRoute, cursor, node?.domain);
	}, [graph, selectedRoute, selectedId, cursor]);
	const activeRoute = routeSelection ?? route;

	// The selected node keeps its label and its parent chain on the map.
	useEffect(() => {
		rendererRef.current?.setSelectedNode(selectedId);
	}, [selectedId, canvasData, isEmpty, storedLoaded]);

	// Route selection: just marks the frame dirty (like settings).
	useEffect(() => {
		rendererRef.current?.setRoute(activeRoute);
	}, [activeRoute, canvasData, isEmpty, storedLoaded]);

	// The camera follows the cursor when its node is off-screen.
	const cursorNodeId = cursor?.node ? `work:${cursor.node}` : null;
	useEffect(() => {
		if (cursorNodeId) rendererRef.current?.panIntoView(cursorNodeId);
	}, [cursorNodeId]);

	// The pane docks beside the canvas, so opening or resizing it narrows the
	// canvas: once the renderer has re-fitted (its ResizeObserver runs after
	// the frame's layout), nudge the camera so the shown node stays in view.
	const shownNodeRef = useRef<string | null>(null);
	const nudgeToShown = useCallback(() => {
		requestAnimationFrame(() =>
			requestAnimationFrame(() => {
				const id = shownNodeRef.current;
				if (id) rendererRef.current?.panIntoView(id);
			}),
		);
	}, []);
	// Feed #2 — settings: just marks the frame dirty. No rebuild, no
	// re-layout, no camera touch. `isEmpty` in the deps: the renderer is
	// created by an effect keyed on it, so the load-time run must re-fire.
	const deferredSettings = useDeferredValue(settings);
	useEffect(() => {
		rendererRef.current?.setSettings(deferredSettings);
	}, [deferredSettings, isEmpty]);

	// Feed #3 — search: matches stay bright, everything else (nodes, edges, labels) dims to 20%.
	// Nothing is hidden, so an open card and the selection ring survive a search.
	useEffect(() => {
		rendererRef.current?.setHighlight(query.trim() ? visibleIds : null);
	}, [visibleIds, query, isEmpty]);

	// Archived work is dropped from the graph payload unless its layer is on, so the search reads it
	// from an unfiltered copy of the same graph endpoint (fetched once, on the first search).
	const [archivedNodes, setArchivedNodes] = useState<KbGraphNode[]>([]);
	const wantsArchived = query.trim() !== "";
	useEffect(() => {
		if (!wantsArchived) return;
		let live = true;
		void fetchKbGraph({ archivedWork: true }, 60_000).then((r) => {
			if (live && r.ok) setArchivedNodes(r.data.nodes.filter((n) => n.kind === "work")); // archived AND graduated/shipped (stage is not "archived" for those)
		});
		return () => {
			live = false;
		};
	}, [wantsArchived]);
	const openWorkInViewer = useCallback((fullId: string) => {
		const open = openViewRef.current;
		return !!open && open.canOpen("work") && open({ kind: "work", id: fullId });
	}, []);

	// Feed #4/#5 — region and physics tuning (physics rebuilds the live sim
	// in place: drag pins survive, a mid-settle change re-anneals).
	const regionTuning = settings.regions;
	const physicsTuning = settings.physics;
	useEffect(() => {
		rendererRef.current?.setRegionTuning(regionTuning);
	}, [regionTuning, isEmpty]);
	useEffect(() => {
		rendererRef.current?.setPhysicsTuning(physicsTuning);
	}, [physicsTuning, isEmpty]);

	// Programmatic focus: frame the node(s), then open its pane.
	const focusNode = useCallback((nodeId: string): boolean => {
		const renderer = rendererRef.current;
		if (!renderer || !renderer.focusOn([nodeId], 3)) return false;
		setSelected({ id: nodeId });
		return true;
	}, []);
	const focusNodes = useCallback((ids: string[], anchorId: string) => {
		const renderer = rendererRef.current;
		if (!renderer || !renderer.focusOn(ids, 2.5)) return;
		setSelected({ id: anchorId });
	}, []);
	const focusNodeRef = useRef(focusNode);
	focusNodeRef.current = focusNode;
	useEffect(() => {
		if (!controllerRef) return;
		controllerRef.current = {
			renderer: () => rendererRef.current,
			focusNode: (id) => focusNodeRef.current(id),
		};
		return () => {
			controllerRef.current = null;
		};
	}, [controllerRef]);

	// The focus param: act once the data feed has handed the renderer its
	// nodes (declared after the feeds, so it runs after them in a commit).
	// A node the search hides clears the search first; a canvas that isn't
	// sized yet is retried for a few frames. onFocusHandled fires only once
	// the focus actually landed (or the retries ran out).
	const onFocusHandledRef = useRef(onFocusHandled);
	onFocusHandledRef.current = onFocusHandled;
	useEffect(() => {
		if (!focusId || isEmpty || !storedLoaded) return;
		let frames = 0;
		let raf = 0;
		const attempt = () => {
			if (focusNodeRef.current(focusId)) {
				onFocusHandledRef.current?.(focusId);
				return;
			}
			if (++frames > 60) {
				onFocusHandledRef.current?.(focusId); // give up; clear the param
				return;
			}
			raf = requestAnimationFrame(attempt);
		};
		attempt();
		return () => cancelAnimationFrame(raf);
	}, [focusId, isEmpty, storedLoaded, canvasData]);

	// A search result: fly to it when it is on the canvas; archived work that is not opens in the viewer.
	const pickResult = useCallback((row: SearchRow) => {
		if (row.onGraph && focusNodeRef.current(row.id)) return;
		if (row.fullId && openWorkInViewer(row.fullId)) return;
		if (row.fullId) setSelected({ id: row.id });
	}, [openWorkInViewer]);

	// The pane's details follow the route cursor's node (when a route is selected).
	const card = useMemo(
		() => (selected ? (describeNode(graph, cursorNodeId ?? selected.id) ?? describeNode(graph, selected.id)) : null),
		[graph, selected, cursorNodeId],
	);
	const routeNav = useMemo<RouteNavModel | null>(() => {
		if (!selectedRoute || !cursor) return null;
		const byRaw = new Map(graph.nodes.map((n) => [rawWorkId(n.id) ?? "", n] as const));
		return {
			route: selectedRoute,
			cursor,
			label: (id) => byRaw.get(id)?.label ?? id,
			stage: (id) => byRaw.get(id)?.stage ?? "",
			onCursor: (next) => setCursorState({ id: selectedId!, cursor: next }),
		};
	}, [graph, selectedRoute, cursor, selectedId]);
	shownNodeRef.current = card?.id ?? null;
	const paneOpen = !!(selected && card && !isEmpty);

	return (
		<div className="flex h-full w-full">
			<div className="relative h-full min-w-0 flex-1">
				{isEmpty ? (
					<div className="flex h-full w-full items-center justify-center px-4">
						<div className="flex flex-col items-center gap-3 text-center text-muted-foreground">
							<WaypointsIcon className="size-10 opacity-40" strokeWidth={1.25} />
							<div className="text-lg font-medium text-foreground">Nothing to show</div>
							<p className="max-w-sm text-sm">
								{graph.domain
									? `The ${graph.domain} domain has no nodes in this view. Clear the domain filter in the display settings.`
									: "The knowledge base has no nodes yet."}
							</p>
						</div>
					</div>
				) : (
					<div ref={containerRef} className="relative h-full w-full">
						{/* THE single canvas: every layer (regions, edges, nodes, both
						    label systems, hover) draws into it, once per frame. */}
						<canvas ref={canvasRef} className="block h-full w-full touch-none" />
						<LiveErrorBoundary>
							<LiveGraphLayer renderer={liveRenderer} settings={settings} />
							<ActivityFeed renderer={liveRenderer} settings={settings} />
						</LiveErrorBoundary>
					</div>
				)}

				{/* Top-right controls — floating containers. wp-no-drag: home's
				    floating drag strip underlays this row — Electron's drag mask
				    ignores z-index, so without an explicit carve-out the controls
				    were unclickable in the desktop app. The row NEVER wraps; in
				    narrow windows the search shrinks. */}
				<div className={`wp-no-drag wp-wco-floating pointer-events-none absolute ${CHROME_LEFT_GUTTER} ${embedded ? "max-md:left-[4rem]" : ""} right-2 top-2 bottom-[calc(var(--chat-bar-top,0px)+12px)] z-10 flex flex-col items-end gap-2`}>
					<div className="pointer-events-auto z-20 flex min-w-0 items-start gap-2">
						<GraphChromeRow
							isEmpty={isEmpty}
							query={query}
							onQuery={setQuery}
							noMatch={false}
							searchNodes={graph.nodes}
							extraNodes={archivedNodes}
							onPick={pickResult}
							searchInputRef={searchInputRef}
							settings={settings}
							changeSettings={changeSettings}
							domains={graph.domains}
							groups={groupState.groups}
							changeGroups={groupState.changeGroups}
							onHome={() => rendererRef.current?.fit()}
						/>
					</div>
				</div>

			</div>
			{selected && card && !isEmpty && (
				<GraphPane
					card={card}
					privateView={settings.privateView}
					routeNav={routeNav}
					onClose={() => setSelected(null)}
					onFocus={(ids) => focusNodes(ids, card.id)}
					onSelectNode={(id) => focusNodeRef.current(id)}
					onNavigate={(href) => router.push(href)}
					onLayout={nudgeToShown}
				/>
			)}
		</div>
	);
}
