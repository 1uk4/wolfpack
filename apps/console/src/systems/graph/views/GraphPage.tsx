"use client";
import { ArrowUpRight } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { parseActivityEvent, type PackGraph } from "@wolfpack/protocol";
import { useRuntime } from "../../../shared/app/app";
import { useTopic } from "../../../shared/events";
import { createGraphSource } from "../api/source";
import { loadGraph, loadPrefs, savePositions, saveSettings } from "../api/load";
import { FLOAT_OMEGA, KEEP_APART_PX, KEEP_DEN_PX, floatStep, keepApart, keepClear, newFloatBody, releaseDrag, wolfGoals, wolfSaveId, type FloatBody, type Pt } from "../model/float";
import { layoutFixed } from "../model/layout";
import { applyActivity, type Errand } from "../model/live";
import { featureProgress, progressShare } from "../model/progress";
import { sanitizePositions, type PositionMap } from "../model/positions";
import { DEFAULT_GRAPH_SETTINGS, type GraphSettings } from "../model/settings";
import { directTrip } from "../model/trips";

const KIND_COLOR: Record<string, string> = {
	hub: "#a78bfa", machine: "#94a3b8", workspace: "#64748b", wolf: "#f59e0b", thread: "#fbbf24",
	"kb-domain": "#38bdf8", "kb-entry": "#7dd3fc", "work-item": "#34d399", "den-topic": "#f472b6", "memory-pipeline": "#fb7185",
};
const NODE_R = 7;
const WOLF_R = 12;
const GRAB_R = 24; // 48 px target
const PROGRESS_GREEN = "#22c55e";

type Loaded = Awaited<ReturnType<typeof loadGraph>>;

export function GraphPage() {
	const rt = useRuntime();
	const source = useMemo(() => createGraphSource<Loaded>({ load: () => loadGraph(rt.client), hub: rt.hub }), [rt]);
	useEffect(() => { source.start(); return () => source.stop(); }, [source]);
	const data = useSyncExternalStore(source.subscribe, source.get, source.get);
	const err = useSyncExternalStore(source.subscribe, source.error, source.error);

	const [settings, setSettings] = useState<GraphSettings>(DEFAULT_GRAPH_SETTINGS);
	const rawSettings = useRef<Record<string, unknown>>({});
	const positions = useRef<PositionMap>({});
	useEffect(() => {
		let off = false;
		loadPrefs(rt.client).then((p) => { if (off) return; rawSettings.current = p.raw; positions.current = p.positions; setSettings(p.settings); }).catch(() => { /* defaults */ });
		return () => { off = true; };
	}, [rt]);

	const errands = useRef(new Map<string, Errand>());
	const nodeIds = useRef(new Set<string>());
	useTopic("pack.activity", (e) => {
		const r = parseActivityEvent((e as { event?: unknown }).event);
		if (r.ok && settings.live) errands.current = applyActivity(errands.current, r.event, nodeIds.current, Date.now());
	});

	const toggleArrows = useCallback(() => {
		const next = { ...settings, depArrows: !settings.depArrows };
		setSettings(next);
		void saveSettings(rt.client, rawSettings.current, next).then(() => { rawSettings.current = { ...rawSettings.current, ...next }; }).catch(() => setSettings(settings));
	}, [rt, settings]);

	const canvas = useRef<HTMLCanvasElement>(null);
	const graph = data?.graph ?? null;
	const progress = useMemo(() => featureProgress(data?.work ?? []), [data]);
	useEffect(() => { nodeIds.current = new Set(graph?.nodes.map((n) => n.id) ?? []); }, [graph]);

	useEffect(() => {
		const el = canvas.current;
		if (!el || !graph) return;
		return runCanvas(el, graph, progress, settings, positions, errands, (p) => { void savePositions(rt.client, sanitizePositions(p)).catch(() => { /* kept in memory */ }); });
	}, [graph, progress, settings, rt]);

	return (
		<section className="flex h-full min-h-0 flex-col" aria-label="Graph">
			<div className="flex items-center gap-2 border-b border-neutral-200 p-2 dark:border-neutral-800">
				<h1 className="mr-auto px-2 text-lg font-medium">Graph</h1>
				<button
					type="button"
					aria-pressed={settings.depArrows}
					onClick={toggleArrows}
					className="inline-flex min-h-11 min-w-11 items-center gap-2 rounded-md px-3 text-sm hover:bg-neutral-100 aria-pressed:bg-neutral-100 dark:hover:bg-neutral-800 dark:aria-pressed:bg-neutral-800"
				>
					<ArrowUpRight className="size-4" aria-hidden />
					Dependency arrows
				</button>
			</div>
			<div className="relative min-h-0 flex-1">
				{graph ? <canvas ref={canvas} className="absolute inset-0 size-full touch-none" role="img" aria-label={`Pack graph: ${graph.nodes.length} nodes`} /> : null}
				{!graph && !err ? <p className="p-6 text-sm text-neutral-500">Loading the graph…</p> : null}
				{!graph && err ? <p className="p-6 text-sm text-red-600 dark:text-red-400">The graph could not be loaded. It retries when the hub changes it.</p> : null}
				{graph && graph.nodes.length <= 1 ? <p className="absolute inset-x-0 top-6 text-center text-sm text-neutral-500">Nothing on the map yet.</p> : null}
			</div>
		</section>
	);
}

/** Draws the graph and runs the floating wolves; returns the cleanup. Dragging a home wolf saves its place. */
function runCanvas(
	el: HTMLCanvasElement, graph: PackGraph, progress: ReturnType<typeof featureProgress>, settings: GraphSettings,
	positions: { current: PositionMap }, errands: { current: Map<string, Errand> }, save: (p: PositionMap) => void,
): () => void {
	const ctx = el.getContext("2d");
	if (!ctx) return () => {};
	const fixed = layoutFixed(graph);
	const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
	const dark = typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
	const ink = dark ? "#e5e5e5" : "#262626";
	const line = dark ? "#525252" : "#a3a3a3";
	const den = fixed.get("hub") ?? { x: 0, y: 0 };
	const bodies = new Map<string, FloatBody>();
	let drag: { id: string; body: FloatBody } | null = null;
	let scale = 1;
	let w = 0;
	let h = 0;
	let raf = 0;

	const resize = () => {
		const r = el.getBoundingClientRect();
		const dpr = window.devicePixelRatio || 1;
		w = r.width; h = r.height;
		el.width = Math.max(1, Math.round(w * dpr)); el.height = Math.max(1, Math.round(h * dpr));
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		let far = 120;
		for (const p of fixed.values()) far = Math.max(far, Math.hypot(p.x - den.x, p.y - den.y));
		scale = Math.min(w, h) / (2 * (far + 60));
	};
	const toWorld = (cx: number, cy: number): Pt => ({ x: (cx - w / 2) / scale + den.x, y: (cy - h / 2) / scale + den.y });
	const toScreen = (p: Pt): Pt => ({ x: (p.x - den.x) * scale + w / 2, y: (p.y - den.y) * scale + h / 2 });

	const frame = (t: number, last: number) => {
		const dt = last ? (t - last) / 1000 : 0;
		const goals = wolfGoals(graph, fixed, den);
		const now = Date.now();
		const homePts: Array<{ id: string; p: Pt }> = [];
		for (const [id, goal] of goals.home) {
			let b = bodies.get(id);
			if (!b) { const s = positions.current[wolfSaveId(id.slice(5))]; b = newFloatBody(s?.x ?? goal.x, s?.y ?? goal.y); bodies.set(id, b); }
			const errand = errands.current.get(id);
			const target = errand && errand.until > now ? fixed.get(errand.target) : undefined;
			let g = goal;
			if (target) g = directTrip(target, b, NODE_R, WOLF_R, 6, scale)[0]!;
			else g = keepClear(goal, den, KEEP_DEN_PX);
			floatStep(b, g, dt, FLOAT_OMEGA, reduced);
			homePts.push({ id, p: b });
		}
		keepApart(homePts.map((x) => x.p), KEEP_APART_PX / 2);

		ctx.clearRect(0, 0, w, h);
		const pos = (id: string): Pt | undefined => bodies.get(id) ?? goals.pinned.get(id) ?? fixed.get(id);
		// Straight edges only; a dependency edge gets an arrowhead unless the toggle is off.
		ctx.lineWidth = 1;
		for (const e of graph.edges) {
			const a = pos(e.from); const b = pos(e.to);
			if (!a || !b || e.kind === "runs" || e.kind === "bound-to") continue;
			const sa = toScreen(a); const sb = toScreen(b);
			ctx.strokeStyle = e.kind === "depends-on" ? PROGRESS_GREEN : line;
			ctx.globalAlpha = e.kind === "hosts" || e.kind === "in" ? 0.35 : 0.7;
			ctx.beginPath(); ctx.moveTo(sa.x, sa.y); ctx.lineTo(sb.x, sb.y); ctx.stroke();
			if (e.kind === "depends-on" && settings.depArrows) arrowHead(ctx, sa, sb, NODE_R + 2);
		}
		ctx.globalAlpha = 1;
		ctx.font = "11px system-ui, sans-serif";
		ctx.textAlign = "center";
		for (const n of graph.nodes) {
			const p = fixed.get(n.id);
			if (!p) continue;
			const s = toScreen(p);
			ctx.fillStyle = KIND_COLOR[n.kind] ?? ink;
			ctx.beginPath(); ctx.arc(s.x, s.y, n.kind === "kb-entry" ? NODE_R - 3 : NODE_R, 0, Math.PI * 2); ctx.fill();
			const share = n.kind === "work-item" ? progressShare(progress.get(n.id.slice(5))) : undefined;
			if (share !== undefined) {
				ctx.strokeStyle = PROGRESS_GREEN; ctx.lineWidth = 3;
				ctx.beginPath(); ctx.arc(s.x, s.y, NODE_R + 4, -Math.PI / 2, -Math.PI / 2 + share * Math.PI * 2); ctx.stroke();
				ctx.lineWidth = 1;
			}
			if (n.kind !== "kb-entry") { ctx.fillStyle = ink; ctx.fillText(n.label.slice(0, 24), s.x, s.y + NODE_R + 14); }
		}
		// Feature wolves sit on their work node; home wolves float.
		for (const p of goals.pinned.values()) {
			const s = toScreen(p);
			ctx.fillStyle = KIND_COLOR.thread!;
			ctx.beginPath(); ctx.arc(s.x + 10, s.y - 10, WOLF_R - 4, 0, Math.PI * 2); ctx.fill();
		}
		for (const { id, p } of homePts) {
			const s = toScreen(p);
			ctx.fillStyle = KIND_COLOR.wolf!;
			ctx.beginPath(); ctx.arc(s.x, s.y, WOLF_R, 0, Math.PI * 2); ctx.fill();
			ctx.fillStyle = ink; ctx.fillText(id.slice(5), s.x, s.y + WOLF_R + 13);
		}
		raf = requestAnimationFrame((n) => frame(n, t));
	};

	const hit = (cx: number, cy: number): string | null => {
		let best: string | null = null; let bd = GRAB_R;
		for (const [id, b] of bodies) { const s = toScreen(b); const d = Math.hypot(s.x - cx, s.y - cy); if (d < bd) { bd = d; best = id; } }
		return best;
	};
	const local = (e: PointerEvent) => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
	const down = (e: PointerEvent) => {
		const c = local(e); const id = hit(c.x, c.y);
		if (!id) return;
		const body = bodies.get(id)!;
		body.pinned = true; drag = { id, body };
		el.setPointerCapture(e.pointerId);
	};
	const move = (e: PointerEvent) => {
		if (!drag) return;
		const c = local(e); const p = toWorld(c.x, c.y);
		drag.body.x = p.x; drag.body.y = p.y;
	};
	const up = () => {
		if (!drag) return;
		const { id, body } = drag; drag = null;
		releaseDrag(body);
		positions.current = { ...positions.current, [wolfSaveId(id.slice(5))]: { x: body.x, y: body.y } };
		save(positions.current);
	};
	resize();
	const ro = new ResizeObserver(resize);
	ro.observe(el);
	el.addEventListener("pointerdown", down);
	el.addEventListener("pointermove", move);
	el.addEventListener("pointerup", up);
	el.addEventListener("pointercancel", up);
	raf = requestAnimationFrame((t) => frame(t, 0));
	return () => {
		cancelAnimationFrame(raf);
		ro.disconnect();
		el.removeEventListener("pointerdown", down);
		el.removeEventListener("pointermove", move);
		el.removeEventListener("pointerup", up);
		el.removeEventListener("pointercancel", up);
	};
}

function arrowHead(ctx: CanvasRenderingContext2D, from: Pt, to: Pt, back: number): void {
	const a = Math.atan2(to.y - from.y, to.x - from.x);
	const x = to.x - Math.cos(a) * back; const y = to.y - Math.sin(a) * back;
	ctx.beginPath();
	ctx.moveTo(x, y);
	ctx.lineTo(x - Math.cos(a - 0.45) * 8, y - Math.sin(a - 0.45) * 8);
	ctx.lineTo(x - Math.cos(a + 0.45) * 8, y - Math.sin(a + 0.45) * 8);
	ctx.closePath(); ctx.fillStyle = PROGRESS_GREEN; ctx.fill();
}
