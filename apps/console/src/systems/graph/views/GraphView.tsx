"use client";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Home, Waypoints } from "lucide-react";
import { GraphCanvasRenderer } from "./canvas/graph-canvas";
import { filterWorkLayer, rendererFeed, toCanvasData } from "../model/kb-graph-model";
import { resolvePositions, type Camera, type PositionMap } from "../model/graph-persistence";
import { nodeHref } from "../model/links";
import type { GraphRenderSettings } from "../model/render-settings";
import type { GraphGroups } from "../model/groups";
import type { KbGraph } from "../model/kb-types";
import type { Position } from "../model/position";
import type { PositionsPref } from "../api/prefs";

const NODE_COLOR_TOKEN = "--primary";

/** Canvas wants hex, the app's tokens are CSS colours: resolve through a 1px canvas. */
const hexCache = new Map<string, string>();
function tokenHex(cssVar: string): string {
	const value = getComputedStyle(document.documentElement).getPropertyValue(cssVar).trim();
	const hit = hexCache.get(cssVar);
	if (hit !== undefined && hit.startsWith(value + "|")) return hit.slice(value.length + 1); // cached per resolved value: a theme change reads a new value
	const hex = resolveHex(value);
	hexCache.set(cssVar, `${value}|${hex}`);
	return hex;
}
function resolveHex(value: string): string {
	if (!value) return "#888888";
	const canvas = document.createElement("canvas");
	canvas.width = 1;
	canvas.height = 1;
	const ctx = canvas.getContext("2d");
	if (!ctx) return "#888888";
	ctx.fillStyle = value;
	ctx.fillRect(0, 0, 1, 1);
	const { data } = ctx.getImageData(0, 0, 1, 1);
	return `#${[data[0]!, data[1]!, data[2]!].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The map. The renderer is built once and kept: a refetch only feeds it new data, so the bodies and the camera stay where they are.
 * Step 3 hangs search, the node card and the settings panel on `GraphViewProps`; step 4 hands the renderer to the live overlay (`onRenderer`).
 */
export interface GraphViewProps {
	graph: KbGraph;
	settings: GraphRenderSettings;
	changeSettings: (update: (cur: GraphRenderSettings) => GraphRenderSettings) => void;
	groups: GraphGroups;
	/** Positions and camera from the prefs; the renderer is not built until they are in (or known unreadable). */
	stored: PositionsPref | null;
	commitPositions: (positions: PositionMap) => void;
	commitCamera: (camera: Camera) => void;
	/** Fires with the renderer once built, and with null when it goes (the live layer attaches here). */
	onRenderer?: (renderer: GraphCanvasRenderer | null) => void;
	onOpen: (href: string) => void;
}

export function GraphView({ graph: rawGraph, settings, changeSettings, groups, stored, commitPositions, commitCamera, onRenderer, onOpen }: GraphViewProps) {
	const canvasRef = useRef<HTMLCanvasElement | null>(null);
	const rendererRef = useRef<GraphCanvasRenderer | null>(null);
	const graph = useMemo(() => filterWorkLayer(rawGraph, settings.layers), [rawGraph, settings.layers]);
	const graphRef = useRef(graph);
	graphRef.current = graph;
	const canvasData = useMemo(() => toCanvasData(graph, { groupBy: settings.groupBy, groups }), [graph, settings.groupBy, groups]);
	const isEmpty = graph.nodes.length === 0;
	const ready = stored !== null;
	const knownRef = useRef<Map<string, Position>>(new Map());
	const cameraRef = useRef<Camera | null>(null);
	const [seeded, setSeeded] = useState(false);
	useEffect(() => {
		if (!stored || seeded) return;
		cameraRef.current = stored.camera; // `stored` is usually still null on the first render: the camera is taken when it arrives, before the renderer is built
		for (const [id, p] of Object.entries(stored.positions)) knownRef.current.set(id, p);
		setSeeded(true);
	}, [stored, seeded]);

	// Callbacks are read through refs so the renderer, built once, never holds a stale closure.
	const cb = useRef({ commitPositions, commitCamera, onOpen, onRenderer });
	cb.current = { commitPositions, commitCamera, onOpen, onRenderer };

	useEffect(() => {
		if (isEmpty || !seeded) return;
		const canvas = canvasRef.current;
		if (!canvas) return;
		let timer: ReturnType<typeof setTimeout> | null = null;
		let last: Camera | null = null;
		const flush = () => {
			if (timer) clearTimeout(timer);
			timer = null;
			if (last) cb.current.commitCamera(last);
			last = null;
		};
		const renderer = new GraphCanvasRenderer(
			canvas,
			{
				onSelect: (nodeId) => {
					const node = graphRef.current.nodes.find((n) => n.id === nodeId);
					const href = node ? nodeHref(node) : null;
					if (href) cb.current.onOpen(href);
				},
				onStageClick: () => {},
				onCameraMove: (t) => {
					last = t;
					if (timer) clearTimeout(timer);
					timer = setTimeout(flush, 800);
				},
				onCommit: (positions) => {
					for (const [id, p] of Object.entries(positions)) knownRef.current.set(id, p);
					cb.current.commitPositions(positions);
				},
			},
			cameraRef.current,
		);
		rendererRef.current = renderer;
		cb.current.onRenderer?.(renderer);
		return () => {
			flush();
			rendererRef.current = null;
			cb.current.onRenderer?.(null);
			renderer.destroy();
		};
	}, [isEmpty, seeded]);

	// Data: a new payload keeps every position the renderer has, then the stored ones; only new nodes are laid out (and remembered).
	useEffect(() => {
		const renderer = rendererRef.current;
		if (!renderer || isEmpty || !seeded) return;
		const known = renderer.positions();
		for (const [id, p] of knownRef.current) if (!known.has(id)) known.set(id, p);
		renderer.setSavedWolves(new Map([...knownRef.current].filter(([id]) => id.startsWith("home:"))));
		const { positions, added } = resolvePositions(canvasData.nodes, canvasData.edges, known, { clusters: canvasData.clusters, groups: canvasData.groups, depSprings: { edges: canvasData.depSprings }, linkLengths: canvasData.linkLengths });
		if (added.length > 0) {
			const batch: PositionMap = {};
			for (const id of added) {
				const p = positions.get(id)!;
				knownRef.current.set(id, p);
				batch[id] = p;
			}
			cb.current.commitPositions(batch);
		}
		renderer.setData({
			...rendererFeed(canvasData, positions),
			colors: { node: tokenHex(NODE_COLOR_TOKEN), edge: tokenHex("--ring"), label: tokenHex("--muted-foreground"), hoverText: tokenHex("--foreground") },
			fontFamily: getComputedStyle(document.body).fontFamily,
		});
	}, [canvasData, isEmpty, seeded]);

	const deferred = useDeferredValue(settings);
	useEffect(() => { rendererRef.current?.setSettings(deferred); }, [deferred, isEmpty, seeded]);
	useEffect(() => { rendererRef.current?.setRegionTuning(settings.regions); }, [settings.regions, isEmpty, seeded]);
	useEffect(() => { rendererRef.current?.setPhysicsTuning(settings.physics); }, [settings.physics, isEmpty, seeded]);

	const fit = useCallback(() => rendererRef.current?.fit(), []);
	const toggleArrows = () => changeSettings((cur) => ({ ...cur, depArrows: !cur.depArrows }));
	const chip = "flex size-11 items-center justify-center rounded-xl border border-neutral-200 bg-white/85 shadow-lg backdrop-blur transition-colors hover:bg-neutral-100 dark:border-neutral-800 dark:bg-neutral-900/85 dark:hover:bg-neutral-800";

	if (isEmpty)
		return (
			<div className="flex h-full w-full items-center justify-center px-4 text-center">
				<div className="flex flex-col items-center gap-3 text-neutral-500">
					<Waypoints className="size-10 opacity-40" strokeWidth={1.25} aria-hidden />
					<div className="text-lg font-medium text-neutral-900 dark:text-neutral-100">Nothing to show</div>
					<p className="max-w-sm text-sm">The knowledge base has no nodes in this view yet.</p>
				</div>
			</div>
		);
	return (
		<div className="relative h-full w-full overflow-hidden">
			<canvas ref={canvasRef} className="absolute inset-0 block size-full touch-none" aria-label="Graph map" />
			{!ready && <div className="absolute inset-0 grid place-items-center text-sm text-neutral-500">Loading the map…</div>}
			<div className="pointer-events-none absolute bottom-3 right-3 flex items-center gap-2">
				<button type="button" aria-label="Dependency arrows" aria-pressed={settings.depArrows} onClick={toggleArrows} className={`pointer-events-auto ${chip} ${settings.depArrows ? "text-teal-600 dark:text-teal-400" : "text-neutral-500"}`}>
					<Waypoints className="size-4" aria-hidden />
				</button>
				<button type="button" aria-label="Fit graph in view" onClick={fit} className={`pointer-events-auto ${chip} text-neutral-600 dark:text-neutral-300`}>
					<Home className="size-4" aria-hidden />
				</button>
			</div>
		</div>
	);
}
