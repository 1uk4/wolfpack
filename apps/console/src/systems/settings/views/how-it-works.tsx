"use client";
// Settings > How it works: the declared maps of the systems. A toolbar (How it works | Cost | Speed, Map | Models, wolf, info), a tab per map, then one map as
// Flow (four lanes, one row band per trigger chain, labelled edges) or Steps (prose), or the read-only Models table, and the prompt viewer drawer.
// Generic over any valid SystemMap. Address: `#/settings?page=how[&map=<id>][&view=steps][&show=models][&node=<id>[&pid=<prompt id>]][&wolf=<name>]`.
import type { PromptView, SystemMap } from "@wolfpack/protocol";
import { Copy, Info, X } from "lucide-react";
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { hashRoute } from "../../../shared/manifest";
import { loadOf, unwrap } from "../../../shared/query/hooks";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import { friendlyLoadError } from "../../../shared/friendly-error";
import { Button, StateBlock } from "../../../shared/ui/page";
import { useResetPrompt, useSavePrompt, useSystemMaps, useWolfNames, useWolfPrompts, useWolfTiers } from "../hooks";
import { routeEdge } from "../model/edge-route";
import { canEditPrompt, estimateTokens, flowLanes, isCoreMap, mapsToShow, modelName, modelRows, nodeOpens, orderParts, type FlowNode } from "../model/system-map";
import { SelectBox } from "./controls";
import { PromptSheet, tk } from "../../../shared/ui/prompt-reader";
import { SettingsPromptReader } from "./prompt-reader-bound";

/** tier -> resolved model id of the wolf being viewed; undefined while loading or when the route is missing. */
const TiersCtx = createContext<Record<string, string> | undefined>(undefined);


function useRoute() {
	const query = useHashQuery();
	const get = (k: string): string | null => query.get(k);
	const go = (patch: Record<string, string | null>): void => {
		const q: Record<string, string> = { page: "how" };
		query.forEach((v, k) => { if (k !== "page" && k !== "sub") q[k] = v; });
		for (const [k, v] of Object.entries(patch)) { if (v === null) delete q[k]; else q[k] = v; }
		goTo(hashRoute("/settings", q));
	};
	return { get, go };
}

const SEG = "inline-flex rounded-lg border border-border p-0.5";
const SEG_BTN = "min-h-11 rounded-md px-3 text-sm aria-selected:bg-accent aria-selected:font-medium disabled:opacity-50 md:min-h-8";

/** The page body: toolbar, then the map tabs and the picked view. */
export function HowItWorks({ promptsHref }: { promptsHref: string }): ReactNode {
	const names = useWolfNames();
	const r = useRoute();
	const [info, setInfo] = useState(false);
	const load = loadOf(names);
	if (load.status === "error") return <StateBlock kind="error" text={friendlyLoadError(names.error ?? load.message, "the wolves")} onRetry={() => void names.refresh()} />;
	if (load.status !== "ready") return <StateBlock kind="loading" text="Loading wolves…" />;
	const wolves = load.data.wolves;
	if (wolves === null) return <StateBlock kind="empty" text="Only the owner can see how it works." />;
	if (wolves.length === 0) return <StateBlock kind="empty" text="No wolves in this pack yet." />;
	const asked = r.get("wolf");
	const wolf = asked && wolves.includes(asked) ? asked : wolves[0]!;
	const show = r.get("show") === "models" ? "models" : "map";
	return (
		<div className="pb-6">
			<div className="mb-4 flex flex-wrap items-center gap-3">
				<div role="tablist" aria-label="Analysis" className={SEG}>
					<button type="button" role="tab" aria-selected className={SEG_BTN}>How it works</button>
					<button type="button" role="tab" aria-selected={false} disabled title="Coming" className={SEG_BTN}>Cost <small className="text-muted-foreground">(coming)</small></button>
					<button type="button" role="tab" aria-selected={false} disabled title="Coming" className={SEG_BTN}>Speed <small className="text-muted-foreground">(coming)</small></button>
				</div>
				<div role="tablist" aria-label="Show" className={SEG}>
					{(["map", "models"] as const).map((v) => (
						<button key={v} type="button" role="tab" aria-selected={show === v} onClick={() => r.go({ show: v === "map" ? null : v })} className={`${SEG_BTN} capitalize`}>{v}</button>
					))}
				</div>
				<div className="ml-auto flex items-center gap-2 text-sm">
					<span className="text-muted-foreground">Viewing for</span>
					<SelectBox label="Wolf" value={wolf} options={wolves.map((w) => ({ value: w, label: w }))} onChange={(w) => r.go({ wolf: w, node: null, pid: null })} />
					<button type="button" aria-label="About this page" onClick={() => setInfo(true)} className="inline-flex size-11 items-center justify-center rounded-md hover:bg-accent md:size-8"><Info className="size-4" /></button>
				</div>
			</div>
			{info ? <InfoSheet promptsHref={promptsHref} onClose={() => setInfo(false)} /> : null}
			<MapsFor key={wolf} wolf={wolf} show={show} />
		</div>
	);
}

function InfoSheet({ promptsHref, onClose }: { promptsHref: string; onClose(): void }): ReactNode {
	return (
		<div className="fixed inset-0 z-45 flex justify-end bg-black/40" role="dialog" aria-label="About How it works" onClick={onClose}>
			<aside className="flex h-full w-full flex-col overflow-hidden bg-background shadow-xl md:w-[420px]" onClick={(e) => e.stopPropagation()}>
				<header className="flex h-[54px] shrink-0 items-center gap-2 border-b border-border px-4"><h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold">How it works</h2>
					<button type="button" aria-label="Close" onClick={onClose} className="inline-flex size-11 items-center justify-center"><X className="size-5" /></button></header>
				<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4 text-sm">
					<p>Each tab is one system, drawn from a map declared next to the code. Triggers start a chain; each chain sits on its own row, left to right: the trigger, who acts, the model call, what is stored.</p>
					<p>Click a step to read its prompt. Edges say what crosses them; click one on the map, or read them all under Steps. Models lists every model call with the tier it runs on and the size of its prompt (≈ characters / 4).</p>
					<p className="text-muted-foreground">Cost and Speed are coming. Choosing a model per step is not available yet.</p>
					<a href={promptsHref} className="inline-flex min-h-11 items-center underline underline-offset-2">All prompts and their text</a>
				</div>
			</aside>
		</div>
	);
}

function MapsFor({ wolf, show }: { wolf: string; show: "map" | "models" }): ReactNode {
	// Core maps are bundled; the route only adds plugin maps, and any failure of it (an older wolf has no route) is ignored.
	const q = useSystemMaps(wolf);
	const tiers = useWolfTiers(wolf).data?.tierModels;
	const r = useRoute();
	const maps = mapsToShow(q.data?.maps as SystemMap[] | undefined);
	const picked = maps.find((m) => m.id === r.get("map")) ?? maps[0]!;
	return (
		<TiersCtx.Provider value={tiers}>
			<div role="tablist" aria-label="Maps" className="mb-4 flex flex-wrap gap-1 border-b border-border">
				{maps.map((m) => (
					<button key={m.id} type="button" role="tab" aria-selected={m.id === picked.id} onClick={() => r.go({ map: m.id, node: null, pid: null })} className="inline-flex min-h-11 items-center gap-1.5 border-b-2 border-transparent px-3 text-sm aria-selected:border-primary aria-selected:font-medium md:min-h-9">
						{m.title}{isCoreMap(m.id) ? <span className="rounded bg-accent px-1 text-[10px] uppercase text-muted-foreground">core</span> : null}
					</button>
				))}
			</div>
			<MapPage map={picked} wolf={wolf} />
		</TiersCtx.Provider>
	);
}

/** Every model call across the maps: where it runs, its tier, and the size of its prompt. Read-only. */
function ModelsTable({ maps, wolf }: { maps: SystemMap[]; wolf: string }): ReactNode {
	const pq = useWolfPrompts(wolf);
	const pl = loadOf(pq);
	const prompts = pl.status === "ready" ? (pl.data.prompts as PromptView[]) : [];
	const tiers = useContext(TiersCtx);
	const rows = modelRows(maps, prompts);
	return (
		<table className="w-full text-left text-sm" data-testid="models-table">
			<thead><tr className="text-xs uppercase tracking-wide text-muted-foreground"><th className="py-2 pr-3 font-normal">Step</th><th className="py-2 pr-3 font-normal">Model</th><th className="py-2 text-right font-normal">Prompt</th></tr></thead>
			<tbody>
				{rows.map((x, i) => (
					<tr key={i} className="border-t border-border"><td className="min-h-11 py-2.5 pr-3">{x.map} · {x.step}</td><td className="py-2.5 pr-3">{modelName(x.tier, tiers)}</td><td className="py-2.5 text-right text-muted-foreground">{x.tokens === null ? "–" : `${tk(x.tokens)} tokens`}</td></tr>
				))}
			</tbody>
		</table>
	);
}

function MapPage({ map, wolf }: { map: SystemMap; wolf: string }): ReactNode {
	const r = useRoute();
	const view = r.get("view") === "steps" ? "steps" : "flow";
	const nodeId = r.get("node");
	const pq = useWolfPrompts(wolf);
	const pl = loadOf(pq);
	const ids = pl.status === "ready" ? (pl.data.prompts as PromptView[]).map((p) => p.id) : null;
	const node = nodeId ? flowLanes(map).flatMap((l) => l.nodes).find((n) => n.id === nodeId) ?? null : null;
	return (
		<>
			<p className="mb-3 text-sm text-muted-foreground">{map.summary}</p>
			<div className="mb-4 flex items-center gap-2">
				<div role="tablist" aria-label="Map view" className={SEG}>
					{(["flow", "steps"] as const).map((v) => (
						<button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => r.go({ view: v === "flow" ? null : v })} className={`${SEG_BTN} capitalize`}>{v}</button>
					))}
				</div>
				{map.verifiedAgainst ? <span className="ml-auto text-xs text-muted-foreground">Checked against code at {map.verifiedAgainst}</span> : null}
			</div>
			{view === "flow" ? <Flow map={map} ids={ids} onOpen={(n) => r.go({ node: n.id, pid: null })} /> : <Steps map={map} ids={ids} onOpen={(n) => r.go({ node: n.id, pid: null })} />}
			{node ? <PromptModal node={node} wolf={wolf} onClose={() => r.go({ node: null, pid: null })} /> : null}
		</>
	);
}

function NodeCard({ n, ids, onOpen, refFn }: { n: FlowNode; ids: readonly string[] | null; onOpen(n: FlowNode): void; refFn?: (el: HTMLElement | null) => void }): ReactNode {
	const tiers = useContext(TiersCtx);
	const tone = n.kind === "model" ? "border-primary/50" : n.kind === "store" ? "border-status-attention/50" : n.kind === "trigger" ? "border-dashed border-status-online/60 px-4" : "border-border";
	const cls = `min-h-11 w-full border bg-card px-3 py-2 text-left ${n.kind === "trigger" ? "rounded-2xl" : "rounded-lg"} min-w-0 break-words ${tone}`;
	const body = (
		<>
			<span className="block break-words text-sm font-medium">{n.label}</span>
			<span className="block break-words text-xs text-muted-foreground">{n.kind === "model" ? modelName(n.tier ?? n.sub, tiers) : n.sub}</span>
		</>
	);
	return nodeOpens(n, ids)
		? <button ref={refFn} type="button" data-id={n.id} onClick={() => onOpen(n)} className={`${cls} hover:bg-accent`}>{body}</button>
		: <div ref={refFn} data-id={n.id} className={cls}>{body}</div>;
}

interface Pt { l: number; r: number; t: number; b: number }

const EDGE_WORDS = { triggers: "triggers", sends: "sends", returns: "returns", writes: "writes to", reads: "reads from" } as const;
/** The label drawn on an edge: "sends prompt + inputs" into a model call, "returns JSON" out of one. */
function edgeWord(map: SystemMap, e: SystemMap["edges"][number]): string {
	if (e.label === "sends" && map.modelCalls.some((c) => c.id === e.to)) return "sends prompt + inputs";
	if (e.label === "returns" && map.modelCalls.some((c) => c.id === e.from)) return "returns JSON";
	return EDGE_WORDS[e.label];
}

function Flow({ map, ids, onOpen }: { map: SystemMap; ids: readonly string[] | null; onOpen(n: FlowNode): void }): ReactNode {
	const lanes = useMemo(() => flowLanes(map), [map]);
	const box = useRef<HTMLDivElement>(null);
	const els = useRef(new Map<string, HTMLElement>());
	const [pts, setPts] = useState<Record<string, Pt>>({});
	const [sel, setSel] = useState<number | null>(null);
	const rowOf = useMemo(() => new Map(lanes.flatMap((l) => l.nodes).map((n) => [n.id, n.row])), [lanes]);
	const laneOf = useMemo(() => new Map(lanes.flatMap((l, c) => l.nodes.map((n) => [n.id, c] as const))), [lanes]);
	const rowKeys = useMemo(() => [...new Set(lanes.flatMap((l) => l.nodes.map((n) => n.row)))].sort((a, b) => a - b), [lanes]);
	useLayoutEffect(() => {
		const measure = (): void => {
			const root = box.current;
			if (!root) return;
			const o = root.getBoundingClientRect();
			const next: Record<string, Pt> = {};
			els.current.forEach((el, id) => { const b = el.getBoundingClientRect(); next[id] = { l: b.left - o.left, r: b.right - o.left, t: b.top - o.top, b: b.bottom - o.top }; });
			setPts(next);
		};
		measure();
		const ro = new ResizeObserver(measure);
		if (box.current) ro.observe(box.current);
		return () => ro.disconnect();
	}, [map]);
	const edges = map.edges;
	const info = sel !== null ? edges[sel] : null;
	return (
		<>
			<div className="hidden overflow-x-auto md:block"><div ref={box} className="relative grid min-w-[1056px] grid-cols-[repeat(4,minmax(180px,1fr))] items-center gap-x-28 gap-y-6" data-testid="flow">
				<svg className="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden="true">
					<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 1L9 5L0 9z" fill="var(--muted-foreground)" /></marker></defs>
					{edges.map((e, i) => {
						const a = pts[e.from], b = pts[e.to];
						if (!a || !b) return null;
						const sameRow = rowOf.get(e.from) === rowOf.get(e.to);
						const fwd = b.l >= a.r - 1;
						const stacked = Math.abs(a.l - b.l) < 4;
						let d: string, lx: number, ly: number;
						if (stacked) {
							const x = (a.l + a.r) / 2, down = b.t >= a.b;
							const y1 = down ? a.b : a.t, y2 = down ? b.t : b.b;
							d = `M${x} ${y1} L${x} ${y2}`; lx = x + 6; ly = (y1 + y2) / 2;
						} else {
							const x1 = fwd ? a.r : a.l, y1 = (a.t + a.b) / 2, x2 = fwd ? b.l : b.r, y2 = (b.t + b.b) / 2, mx = (x1 + x2) / 2;
							const routed = !fwd || Math.abs((laneOf.get(e.from) ?? 0) - (laneOf.get(e.to) ?? 0)) > 1 ? routeEdge({ id: e.from, ...a }, { id: e.to, ...b }, Object.entries(pts).map(([id, p]) => ({ id, ...p }))) : null;
							if (routed) { d = routed.points.map((q, k) => `${k ? "L" : "M"}${q.x} ${q.y}`).join(" "); lx = routed.label.x; ly = routed.label.y; }
							else if (sameRow) { d = `M${x1} ${y1} L${x2} ${y1}`; lx = mx; ly = y1 - 5; }
							else { d = `M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`; lx = mx; ly = (y1 + y2) / 2 - 4; }
						}
						const on = sel === i;
						return (
							<g key={i} className="pointer-events-auto cursor-pointer" onClick={() => setSel(on ? null : i)}>
								<title>{e.crosses}</title>
								<path d={d} fill="none" stroke={on ? "var(--status-online)" : "var(--muted-foreground)"} strokeWidth={on ? 2 : 1.3} markerEnd="url(#ah)" />
								<path d={d} fill="none" stroke="transparent" strokeWidth={14} />
								<text x={lx} y={ly} textAnchor={stacked ? "start" : "middle"} className="fill-current text-[10px] text-muted-foreground" style={{ paintOrder: "stroke", stroke: "var(--background)", strokeWidth: 3 }}>{edgeWord(map, e)}</text>
							</g>
						);
					})}
				</svg>
				{lanes.map((l, c) => <div key={l.title} style={{ gridColumn: c + 1, gridRow: 1 }} className="text-xs uppercase tracking-wide text-muted-foreground">{l.title}</div>)}
				{lanes.flatMap((l, c) => rowKeys.map((rk) => {
					const cell = l.nodes.filter((n) => n.row === rk);
					return cell.length === 0 ? null : (
						<div key={`${c}-${rk}`} style={{ gridColumn: c + 1, gridRow: rowKeys.indexOf(rk) + 2 }} className="flex flex-col gap-4">
							{cell.map((n) => <NodeCard key={n.id} n={n} ids={ids} onOpen={onOpen} refFn={(el) => { if (el) els.current.set(n.id, el); else els.current.delete(n.id); }} />)}
						</div>
					);
				}))}
			</div>
			</div>
			{/* Phone: lanes stack, edges are a list. */}
			<div className="flex flex-col gap-4 md:hidden">
				{lanes.map((l) => (
					<div key={l.title} className="flex flex-col gap-2">
						<div className="text-xs uppercase tracking-wide text-muted-foreground">{l.title}</div>
						{l.nodes.map((n) => <NodeCard key={n.id} n={n} ids={ids} onOpen={onOpen} />)}
					</div>
				))}
			</div>
			{info ? <div className="mt-2 rounded-lg border border-border p-3 text-sm" role="status"><b>{edgeWord(map, info)}</b> <span className="text-muted-foreground">{label(map, info.from)} → {label(map, info.to)}</span><p className="mt-1">{info.crosses}</p></div> : null}
		</>
	);
}

function label(map: SystemMap, id: string): string {
	return flowLanes(map).flatMap((l) => l.nodes).find((n) => n.id === id)?.label ?? id;
}

/** The same nodes and edges in prose: one step per node, chain band by chain band, left to right, with what it sends and reads. */
function Steps({ map, ids, onOpen }: { map: SystemMap; ids: readonly string[] | null; onOpen(n: FlowNode): void }): ReactNode {
	const tiers = useContext(TiersCtx);
	const nodes = flowLanes(map).flatMap((l) => l.nodes).sort((a, b) => a.row - b.row || a.lane - b.lane);
	return (
		<ol className="flex flex-col gap-3">
			{nodes.map((n, i) => {
				const out = map.edges.filter((e) => e.from === n.id);
				const inn = map.edges.filter((e) => e.to === n.id);
				return (
					<li key={n.id} className="rounded-lg border border-border p-3 text-sm">
						<div className="flex items-baseline gap-2"><span className="text-muted-foreground">{i + 1}.</span>
							{nodeOpens(n, ids) ? <button type="button" onClick={() => onOpen(n)} className="min-h-11 text-left font-medium underline-offset-2 hover:underline md:min-h-0">{n.label}</button> : <b>{n.label}</b>}
							<span className="text-muted-foreground">{n.kind === "model" ? modelName(n.tier ?? n.sub, tiers) : n.sub}</span></div>
						{out.map((e, k) => <p key={`o${k}`} className="mt-1">It <b>{edgeWord(map, e)}</b> {label(map, e.to)}: <span className="text-muted-foreground">{e.crosses}</span></p>)}
						{inn.map((e, k) => <p key={`i${k}`} className="mt-1 text-muted-foreground">From {label(map, e.from)} ({edgeWord(map, e)}): {e.crosses}</p>)}
						{n.codeRef ? <code className="mt-1 block truncate text-xs text-muted-foreground">{n.codeRef}</code> : null}
					</li>
				);
			})}
		</ol>
	);
}

function PromptModal({ node, wolf, onClose }: { node: FlowNode; wolf: string; onClose(): void }): ReactNode {
	const r = useRoute();
	const q = useWolfPrompts(wolf);
	const load = loadOf(q);
	const rows = load.status === "ready" ? (load.data.prompts as PromptView[]) : null;
	const ids = node.kind === "model" ? node.promptIds ?? [] : rows?.some((p) => p.id === node.id) ? [node.id] : [];
	const pid = ids.includes(r.get("pid") ?? "") ? r.get("pid")! : ids[0] ?? null;
	const prompt = rows?.find((p) => p.id === pid) ?? null;
	let body: ReactNode;
	if (load.status === "error") body = <StateBlock kind="error" text={friendlyLoadError(q.error ?? load.message, "prompt texts")} onRetry={() => void q.refresh()} />;
	else if (!rows) body = <StateBlock kind="loading" text="Loading prompt…" />;
	else if (node.kind === "model" && ids.length === 0) body = <p className="p-4 text-sm text-muted-foreground">Prompt lives on the hub, not viewable yet.</p>;
	else if (ids.length === 0) body = <p className="p-4 text-sm text-muted-foreground">This step has no prompt.</p>;
	else if (!prompt) body = <StateBlock kind="empty" text={`Prompt not found: ${pid}`} />;
	else body = (
		<>
			{ids.length > 1 ? <div className="flex flex-wrap gap-1 px-4 pt-3">{ids.map((i) => <button key={i} type="button" aria-pressed={i === pid} onClick={() => r.go({ pid: i })} className="min-h-11 rounded-md px-2 text-xs hover:bg-accent aria-pressed:bg-accent md:min-h-8">{rows?.find((x) => x.id === i)?.label ?? i}</button>)}</div> : null}
			<SettingsPromptReader key={prompt.id} p={prompt} wolf={wolf} canEdit={canEditPrompt(prompt.id) && prompt.editable} />
		</>
	);
	return <PromptSheet title={node.label} label={`Prompt for ${node.label}`} onClose={onClose}>{body}</PromptSheet>;
}
