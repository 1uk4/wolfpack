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
import { Button, StateBlock } from "../../../shared/ui/page";
import { useResetPrompt, useSavePrompt, useSystemMaps, useWolfNames, useWolfPrompts, useWolfTiers } from "../hooks";
import { canEditPrompt, estimateTokens, flowLanes, isMissingRoute, modelName, modelRows, orderParts, type FlowNode } from "../model/system-map";
import { SelectBox } from "./controls";

/** tier -> resolved model id of the wolf being viewed; undefined while loading or when the route is missing. */
const TiersCtx = createContext<Record<string, string> | undefined>(undefined);

const tk = (n: number): string => `≈${n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, "")}k` : n}`;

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
const SEG_BTN = "min-h-11 rounded-md px-3 text-sm aria-selected:bg-neutral-500/15 aria-selected:font-medium disabled:opacity-50 md:min-h-8";

/** The page body: toolbar, then the map tabs and the picked view. */
export function HowItWorks({ promptsHref }: { promptsHref: string }): ReactNode {
	const names = useWolfNames();
	const r = useRoute();
	const [info, setInfo] = useState(false);
	const load = loadOf(names);
	if (load.status === "error") return <StateBlock kind="error" text={load.message} onRetry={() => void names.refresh()} />;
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
					<button type="button" aria-label="About this page" onClick={() => setInfo(true)} className="inline-flex size-11 items-center justify-center rounded-md hover:bg-neutral-500/10 md:size-8"><Info className="size-4" /></button>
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
	const q = useSystemMaps(wolf);
	const tiers = useWolfTiers(wolf).data?.tierModels;
	const r = useRoute();
	const load = loadOf(q);
	if (q.data === undefined && q.error && isMissingRoute(q.error)) {
		return (
			<div role="status" className="flex flex-col items-start gap-2 p-4 text-sm text-muted-foreground">
				<p>This wolf&apos;s runtime doesn&apos;t serve maps yet. Update it from Pack.</p>
				<Button onClick={() => void q.refresh()}>Retry</Button>
			</div>
		);
	}
	if (load.status === "error") return <StateBlock kind="error" text={load.message} onRetry={() => void q.refresh()} />;
	if (load.status !== "ready") return <StateBlock kind="loading" text="Loading maps…" />;
	const maps = load.data.maps as SystemMap[];
	if (maps.length === 0) return <StateBlock kind="empty" text="No maps are declared yet." />;
	if (show === "models") return <TiersCtx.Provider value={tiers}><ModelsTable maps={maps} wolf={wolf} /></TiersCtx.Provider>;
	const picked = maps.find((m) => m.id === r.get("map")) ?? maps[0]!;
	return (
		<TiersCtx.Provider value={tiers}>
			<div role="tablist" aria-label="Maps" className="mb-4 flex flex-wrap gap-1 border-b border-border">
				{maps.map((m) => (
					<button key={m.id} type="button" role="tab" aria-selected={m.id === picked.id} onClick={() => r.go({ map: m.id, node: null, pid: null })} className="inline-flex min-h-11 items-center gap-1.5 border-b-2 border-transparent px-3 text-sm aria-selected:border-primary aria-selected:font-medium md:min-h-9">
						{m.title}<span className="rounded bg-neutral-500/15 px-1 text-[10px] uppercase text-muted-foreground">core</span>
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
				{map.verifiedAgainst ? <span className="ml-auto text-xs text-muted-foreground">Checked against {map.verifiedAgainst}</span> : null}
			</div>
			{view === "flow" ? <Flow map={map} onOpen={(n) => r.go({ node: n.id, pid: null })} /> : <Steps map={map} onOpen={(n) => r.go({ node: n.id, pid: null })} />}
			{node ? <PromptDrawer node={node} wolf={wolf} onClose={() => r.go({ node: null, pid: null })} /> : null}
		</>
	);
}

/** Nodes that open the prompt viewer: model calls, and any node whose id is a catalog prompt id (checked in the drawer). */
const opens = (n: FlowNode): boolean => n.kind === "model" || n.kind === "actor" || n.kind === "code";

function NodeCard({ n, onOpen, refFn }: { n: FlowNode; onOpen(n: FlowNode): void; refFn?: (el: HTMLElement | null) => void }): ReactNode {
	const tiers = useContext(TiersCtx);
	const tone = n.kind === "model" ? "border-violet-500/50" : n.kind === "store" ? "border-amber-500/50" : n.kind === "trigger" ? "border-dashed border-teal-500/60 rounded-full px-4" : "border-border";
	const cls = `min-h-11 w-full border bg-card px-3 py-2 text-left ${n.kind === "trigger" ? "rounded-full" : "rounded-lg"} ${tone}`;
	const body = (
		<>
			<span className="block text-sm font-medium">{n.label}</span>
			<span className="block text-xs text-muted-foreground">{n.kind === "model" ? modelName(n.tier ?? n.sub, tiers) : n.sub}</span>
		</>
	);
	return opens(n)
		? <button ref={refFn} type="button" data-id={n.id} onClick={() => onOpen(n)} className={`${cls} hover:bg-neutral-500/10`}>{body}</button>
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

function Flow({ map, onOpen }: { map: SystemMap; onOpen(n: FlowNode): void }): ReactNode {
	const lanes = useMemo(() => flowLanes(map), [map]);
	const box = useRef<HTMLDivElement>(null);
	const els = useRef(new Map<string, HTMLElement>());
	const [pts, setPts] = useState<Record<string, Pt>>({});
	const [sel, setSel] = useState<number | null>(null);
	const rowOf = useMemo(() => new Map(lanes.flatMap((l) => l.nodes).map((n) => [n.id, n.row])), [lanes]);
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
			<div ref={box} className="relative hidden grid-cols-4 items-center gap-x-28 gap-y-6 md:grid" data-testid="flow">
				<svg className="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden="true">
					<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 1L9 5L0 9z" fill="#4a6288" /></marker></defs>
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
							if (sameRow) { d = `M${x1} ${y1} L${x2} ${y1}`; lx = mx; ly = y1 - 5; }
							else { d = `M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`; lx = mx; ly = (y1 + y2) / 2 - 4; }
						}
						const on = sel === i;
						return (
							<g key={i} className="pointer-events-auto cursor-pointer" onClick={() => setSel(on ? null : i)}>
								<title>{e.crosses}</title>
								<path d={d} fill="none" stroke={on ? "#2dd4bf" : "#4a6288"} strokeWidth={on ? 2 : 1.3} markerEnd="url(#ah)" />
								<path d={d} fill="none" stroke="transparent" strokeWidth={14} />
								<text x={lx} y={ly} textAnchor={stacked ? "start" : "middle"} className="fill-current text-[10px] text-muted-foreground" style={{ paintOrder: "stroke", stroke: "var(--background, #fff)", strokeWidth: 3 }}>{edgeWord(map, e)}</text>
							</g>
						);
					})}
				</svg>
				{lanes.map((l, c) => <div key={l.title} style={{ gridColumn: c + 1, gridRow: 1 }} className="text-xs uppercase tracking-wide text-muted-foreground">{l.title}</div>)}
				{lanes.flatMap((l, c) => rowKeys.map((rk) => {
					const cell = l.nodes.filter((n) => n.row === rk);
					return cell.length === 0 ? null : (
						<div key={`${c}-${rk}`} style={{ gridColumn: c + 1, gridRow: rowKeys.indexOf(rk) + 2 }} className="flex flex-col gap-4">
							{cell.map((n) => <NodeCard key={n.id} n={n} onOpen={onOpen} refFn={(el) => { if (el) els.current.set(n.id, el); else els.current.delete(n.id); }} />)}
						</div>
					);
				}))}
			</div>
			{/* Phone: lanes stack, edges are a list. */}
			<div className="flex flex-col gap-4 md:hidden">
				{lanes.map((l) => (
					<div key={l.title} className="flex flex-col gap-2">
						<div className="text-xs uppercase tracking-wide text-muted-foreground">{l.title}</div>
						{l.nodes.map((n) => <NodeCard key={n.id} n={n} onOpen={onOpen} />)}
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
function Steps({ map, onOpen }: { map: SystemMap; onOpen(n: FlowNode): void }): ReactNode {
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
							{opens(n) ? <button type="button" onClick={() => onOpen(n)} className="min-h-11 text-left font-medium underline-offset-2 hover:underline md:min-h-0">{n.label}</button> : <b>{n.label}</b>}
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

function PromptDrawer({ node, wolf, onClose }: { node: FlowNode; wolf: string; onClose(): void }): ReactNode {
	const r = useRoute();
	const q = useWolfPrompts(wolf);
	const load = loadOf(q);
	const rows = load.status === "ready" ? (load.data.prompts as PromptView[]) : null;
	const ids = node.kind === "model" ? node.promptIds ?? [] : rows?.some((p) => p.id === node.id) ? [node.id] : [];
	const pid = ids.includes(r.get("pid") ?? "") ? r.get("pid")! : ids[0] ?? null;
	const prompt = rows?.find((p) => p.id === pid) ?? null;
	let body: ReactNode;
	if (load.status === "error") body = <StateBlock kind="error" text={load.message} onRetry={() => void q.refresh()} />;
	else if (!rows) body = <StateBlock kind="loading" text="Loading prompt…" />;
	else if (node.kind === "model" && ids.length === 0) body = <p className="p-4 text-sm text-muted-foreground">Prompt lives on the hub, not viewable yet.</p>;
	else if (ids.length === 0) body = <p className="p-4 text-sm text-muted-foreground">This step has no prompt.</p>;
	else if (!prompt) body = <StateBlock kind="empty" text={`Prompt not found: ${pid}`} />;
	else body = (
		<>
			{ids.length > 1 ? <div className="flex flex-wrap gap-1 px-4 pt-3">{ids.map((i) => <button key={i} type="button" aria-pressed={i === pid} onClick={() => r.go({ pid: i })} className="min-h-11 rounded-md px-2 text-xs hover:bg-neutral-500/10 aria-pressed:bg-neutral-500/15 md:min-h-8">{i}</button>)}</div> : null}
			<PromptBody key={prompt.id} p={prompt} wolf={wolf} />
		</>
	);
	return (
		<div className="fixed inset-0 z-45 flex justify-end bg-black/40" role="dialog" aria-label={`Prompt for ${node.label}`} onClick={onClose}>
			<aside className="flex h-full w-full flex-col overflow-hidden bg-background shadow-xl md:w-[560px]" onClick={(e) => e.stopPropagation()}>
				<header className="flex h-[54px] shrink-0 items-center gap-2 border-b border-border px-4"><h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold">{node.label}</h2>
					<button type="button" aria-label="Close" onClick={onClose} className="inline-flex size-11 items-center justify-center"><X className="size-5" /></button></header>
				<div className="min-h-0 flex-1 overflow-auto">{body}</div>
			</aside>
		</div>
	);
}

function PromptBody({ p, wolf }: { p: PromptView; wolf: string }): ReactNode {
	const writes = useWritesEnabled();
	const save = useSavePrompt();
	const reset = useResetPrompt();
	const [find, setFind] = useState("");
	const [closed, setClosed] = useState<Set<number>>(new Set());
	const [editing, setEditing] = useState(false);
	const area = useRef<HTMLTextAreaElement>(null);
	const [msg, setMsg] = useState<string | null>(null);
	const parts = orderParts(p.parts);
	const sections = parts.length > 0 ? parts.map((x) => ({ title: x.kind, text: p.text.slice(x.start, x.end) })) : [{ title: "body", text: p.text }];
	const needle = find.trim().toLowerCase();
	const hits = needle ? p.text.toLowerCase().split(needle).length - 1 : 0;
	const mark = (t: string): ReactNode => {
		if (!needle) return t;
		const out: ReactNode[] = [];
		let at = 0, k = 0;
		for (let i = t.toLowerCase().indexOf(needle); i >= 0; i = t.toLowerCase().indexOf(needle, at)) { out.push(t.slice(at, i), <mark key={k++}>{t.slice(i, i + needle.length)}</mark>); at = i + needle.length; }
		out.push(t.slice(at));
		return out;
	};
	const allOpen = closed.size === 0;
	const notes = p.placeholderNotes ?? {};
	const names = [...new Set([...(p.placeholders ?? []), ...Object.keys(notes)])];
	const run = async (job: () => Promise<unknown>): Promise<void> => { setMsg(null); try { await job(); setEditing(false); } catch (e) { setMsg(e instanceof Error ? e.message : "Save failed"); } };
	return (
		<div className="flex flex-col gap-4 p-4 text-sm" data-testid="prompt-view">
			<div>
				<div className="font-medium">{p.label}</div>
				<div className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
					<span>{p.shape === "fragment" ? `Fragment of ${p.partOf ?? "another prompt"}${p.position ? `, ${p.position}` : ""}` : p.shape === "complete" ? "Complete prompt" : p.group}</span>
					<span>{tk(estimateTokens(p.text))} tokens</span>
					{p.source === "override" ? <span>edited</span> : null}
				</div>
				{p.sentWhen ? <p className="mt-2">Sent: {p.sentWhen}</p> : null}
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<input type="search" aria-label="Search in prompt" placeholder="Search" value={find} onChange={(e) => setFind(e.target.value)} className="min-h-11 min-w-0 flex-1 rounded-lg border border-border bg-transparent px-2.5 md:min-h-8" />
				{needle ? <span className="text-xs text-muted-foreground">{hits} found</span> : null}
				<Button label="Copy prompt" onClick={() => void navigator.clipboard?.writeText(p.text)}><Copy className="size-4" /></Button>
				<Button onClick={() => setClosed(allOpen ? new Set(sections.map((_, i) => i)) : new Set())}>{allOpen ? "Collapse" : "Expand"}</Button>
				{canEditPrompt(p.id) && p.editable ? <Button disabled={!writes} onClick={() => setEditing(!editing)}>{editing ? "Cancel" : "Edit"}</Button> : null}
			</div>
			{sections.length > 1 ? <nav aria-label="Outline" className="flex flex-wrap gap-1">{sections.map((s, i) => <a key={i} href={`#prompt-part-${i}`} onClick={(e) => { e.preventDefault(); setClosed((c) => { const n = new Set(c); n.delete(i); return n; }); document.getElementById(`prompt-part-${i}`)?.scrollIntoView?.({ block: "start" }); }} className="rounded-md bg-neutral-500/10 px-2 py-1 text-xs capitalize">{s.title}</a>)}</nav> : null}
			{editing ? (
				<div className="flex flex-col gap-2">
					<textarea ref={area} aria-label={`${p.label} text`} defaultValue={p.text} rows={12} className="w-full rounded-md border border-neutral-500/30 bg-transparent p-2 font-mono text-xs" />
					<div className="flex gap-2">
						<Button label={`Save ${p.label}`} onClick={() => void run(() => unwrap(save.run({ name: wolf, id: p.id, text: area.current?.value ?? p.text, etag: p.etag })))}>Save</Button>
						{p.source === "override" ? <Button onClick={() => void run(() => unwrap(reset.run({ name: wolf, id: p.id, etag: p.etag })))}>Reset to built-in</Button> : null}
					</div>
					{msg ? <p role="alert" className="text-red-500">{msg}</p> : null}
				</div>
			) : sections.map((s, i) => (
				<section key={i} id={`prompt-part-${i}`}>
					<button type="button" aria-expanded={!closed.has(i)} onClick={() => setClosed((c) => { const n = new Set(c); if (n.has(i)) n.delete(i); else n.add(i); return n; })} className="min-h-11 text-xs font-medium uppercase tracking-wide text-muted-foreground md:min-h-6">{closed.has(i) ? "▸" : "▾"} {s.title}</button>
					{closed.has(i) ? null : <pre className="whitespace-pre-wrap break-words rounded-md bg-neutral-500/10 p-3 font-mono text-xs">{mark(s.text)}</pre>}
				</section>
			))}
			{p.contract ? <section><div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Output contract</div><pre className="mt-1 whitespace-pre-wrap break-words rounded-md bg-neutral-500/10 p-3 font-mono text-xs">{p.contract}</pre></section> : null}
			{names.length > 0 ? (
				<section>
					<div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Inputs</div>
					<table className="w-full text-left text-xs"><tbody>{names.map((n) => <tr key={n} className="border-t border-border"><td className="py-1.5 pr-3 font-mono">{`{{${n}}}`}</td><td className="py-1.5 text-muted-foreground">{notes[n] ?? ""}</td></tr>)}</tbody></table>
				</section>
			) : null}
		</div>
	);
}
