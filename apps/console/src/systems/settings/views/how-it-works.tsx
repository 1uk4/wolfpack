"use client";
// Settings > How it works: the declared maps of the systems (landing), one map as Flow (four lanes with labelled edges) or Steps (prose), and the
// prompt viewer drawer. Generic over any valid SystemMap. Address: `#/settings?page=how[&map=<id>[&view=steps][&node=<id>[&pid=<prompt id>]]][&wolf=<name>]`.
import type { PromptView, SystemMap } from "@wolfpack/protocol";
import { Copy, X } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { hashRoute } from "../../../shared/manifest";
import { loadOf, unwrap } from "../../../shared/query/hooks";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import { Button, StateBlock } from "../../../shared/ui/page";
import { SettingsGoRow, SettingsGroup } from "../../../shared/ui/settings-rows";
import { useResetPrompt, useSavePrompt, useSystemMaps, useWolfNames, useWolfPrompts } from "../hooks";
import { canEditPrompt, estimateTokens, flowLanes, orderParts, type FlowNode } from "../model/system-map";
import { SelectBox } from "./controls";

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

/** The page body: wolf picker, then the landing or the picked map. */
export function HowItWorks({ promptsHref }: { promptsHref: string }): ReactNode {
	const names = useWolfNames();
	const r = useRoute();
	const load = loadOf(names);
	if (load.status === "error") return <StateBlock kind="error" text={load.message} onRetry={() => void names.refresh()} />;
	if (load.status !== "ready") return <StateBlock kind="loading" text="Loading wolves…" />;
	const wolves = load.data.wolves;
	if (wolves === null) return <StateBlock kind="empty" text="Only the owner can see how it works." />;
	if (wolves.length === 0) return <StateBlock kind="empty" text="No wolves in this pack yet." />;
	const asked = r.get("wolf");
	const wolf = asked && wolves.includes(asked) ? asked : wolves[0]!;
	return (
		<div className="pb-6">
			<div className="mb-4 flex items-center gap-2 text-sm">
				<span className="text-muted-foreground">Viewing for</span>
				<SelectBox label="Wolf" value={wolf} options={wolves.map((w) => ({ value: w, label: w }))} onChange={(w) => r.go({ wolf: w, node: null, pid: null })} />
			</div>
			<MapsFor key={wolf} wolf={wolf} promptsHref={promptsHref} />
		</div>
	);
}

function MapsFor({ wolf, promptsHref }: { wolf: string; promptsHref: string }): ReactNode {
	const q = useSystemMaps(wolf);
	const r = useRoute();
	const load = loadOf(q);
	if (load.status === "error") return <StateBlock kind="error" text={load.message} onRetry={() => void q.refresh()} />;
	if (load.status !== "ready") return <StateBlock kind="loading" text="Loading maps…" />;
	const maps = load.data.maps as SystemMap[];
	if (maps.length === 0) return <StateBlock kind="empty" text="No maps are declared yet." />;
	const picked = maps.find((m) => m.id === r.get("map"));
	if (picked) return <MapPage map={picked} wolf={wolf} />;
	return (
		<>
			<SettingsGroup>
				{maps.map((m) => (
					<SettingsGoRow key={m.id} href={hashRoute("/settings", { page: "how", map: m.id, ...(wolf ? { wolf } : {}) })} detail={<span className="hidden max-w-[320px] truncate md:inline">{m.summary}</span>}>{m.title}</SettingsGoRow>
				))}
			</SettingsGroup>
			<SettingsGroup title="Prompts"><SettingsGoRow href={promptsHref}>All prompts and their text</SettingsGoRow></SettingsGroup>
		</>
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
				<div role="tablist" aria-label="Map view" className="inline-flex rounded-lg border border-border p-0.5">
					{(["flow", "steps"] as const).map((v) => (
						<button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => r.go({ view: v === "flow" ? null : v })} className="min-h-11 rounded-md px-3 text-sm capitalize aria-selected:bg-neutral-500/15 aria-selected:font-medium md:min-h-8">{v}</button>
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
	const tone = n.kind === "model" ? "border-violet-500/50" : n.kind === "store" ? "border-amber-500/50" : n.kind === "trigger" ? "border-teal-500/50" : "border-border";
	const body = (
		<>
			<span className="block truncate text-sm font-medium">{n.label}</span>
			<span className="block truncate text-xs text-muted-foreground">{n.sub}</span>
		</>
	);
	return opens(n)
		? <button ref={refFn} type="button" data-id={n.id} onClick={() => onOpen(n)} className={`min-h-11 w-full rounded-lg border bg-card px-3 py-2 text-left hover:bg-neutral-500/10 ${tone}`}>{body}</button>
		: <div ref={refFn} data-id={n.id} className={`min-h-11 w-full rounded-lg border bg-card px-3 py-2 ${tone}`}>{body}</div>;
}

interface Pt { l: number; r: number; t: number; b: number }

function Flow({ map, onOpen }: { map: SystemMap; onOpen(n: FlowNode): void }): ReactNode {
	const lanes = useMemo(() => flowLanes(map), [map]);
	const box = useRef<HTMLDivElement>(null);
	const els = useRef(new Map<string, HTMLElement>());
	const [pts, setPts] = useState<Record<string, Pt>>({});
	const [sel, setSel] = useState<number | null>(null);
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
	const edges = map.edges.map((e) => ({ ...e }));
	const info = sel !== null ? edges[sel] : null;
	return (
		<>
			<div ref={box} className="relative hidden gap-6 md:grid md:grid-cols-4" data-testid="flow">
				<svg className="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden="true">
					<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 1L9 5L0 9z" fill="#4a6288" /></marker></defs>
					{edges.map((e, i) => {
						const a = pts[e.from], b = pts[e.to];
						if (!a || !b) return null;
						const fwd = b.l >= a.r - 1;
						const x1 = fwd ? a.r : a.l, y1 = (a.t + a.b) / 2, x2 = fwd ? b.l : b.r, y2 = (b.t + b.b) / 2, mx = (x1 + x2) / 2;
						return (
							<g key={i} className="pointer-events-auto cursor-pointer" onClick={() => setSel(sel === i ? null : i)}>
								<title>{e.crosses}</title>
								<path d={`M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`} fill="none" stroke={sel === i ? "#2dd4bf" : "#4a6288"} strokeWidth={sel === i ? 2 : 1.3} markerEnd="url(#ah)" />
								<path d={`M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`} fill="none" stroke="transparent" strokeWidth={14} />
								<text x={mx} y={(y1 + y2) / 2 - 4} textAnchor="middle" className="fill-current text-[10px] text-muted-foreground">{e.label}</text>
							</g>
						);
					})}
				</svg>
				{lanes.map((l) => (
					<div key={l.title} className="flex flex-col gap-4">
						<div className="text-xs uppercase tracking-wide text-muted-foreground">{l.title}</div>
						{l.nodes.map((n) => <NodeCard key={n.id} n={n} onOpen={onOpen} refFn={(el) => { if (el) els.current.set(n.id, el); else els.current.delete(n.id); }} />)}
					</div>
				))}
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
			<ul className="mt-4 flex flex-col gap-1 text-sm" aria-label="Connections">
				{edges.map((e, i) => (
					<li key={i}>
						<button type="button" onClick={() => setSel(sel === i ? null : i)} aria-pressed={sel === i} title={e.crosses} className="min-h-11 w-full rounded-md px-2 text-left hover:bg-neutral-500/10 aria-pressed:bg-neutral-500/15 md:min-h-8"><b>{e.label}</b> <span className="text-muted-foreground">{label(map, e.from)} → {label(map, e.to)}</span></button>
					</li>
				))}
			</ul>
			{info ? <div className="mt-2 rounded-lg border border-border p-3 text-sm" role="status"><b>{info.label}</b> <span className="text-muted-foreground">{label(map, info.from)} → {label(map, info.to)}</span><p className="mt-1">{info.crosses}</p></div> : null}
		</>
	);
}

function label(map: SystemMap, id: string): string {
	return flowLanes(map).flatMap((l) => l.nodes).find((n) => n.id === id)?.label ?? id;
}

/** The same nodes and edges in prose: one step per node, in lane order, with what it sends and reads. */
function Steps({ map, onOpen }: { map: SystemMap; onOpen(n: FlowNode): void }): ReactNode {
	const nodes = flowLanes(map).flatMap((l) => l.nodes);
	return (
		<ol className="flex flex-col gap-3">
			{nodes.map((n, i) => {
				const out = map.edges.filter((e) => e.from === n.id);
				const inn = map.edges.filter((e) => e.to === n.id);
				return (
					<li key={n.id} className="rounded-lg border border-border p-3 text-sm">
						<div className="flex items-baseline gap-2"><span className="text-muted-foreground">{i + 1}.</span>
							{opens(n) ? <button type="button" onClick={() => onOpen(n)} className="min-h-11 text-left font-medium underline-offset-2 hover:underline md:min-h-0">{n.label}</button> : <b>{n.label}</b>}
							<span className="text-muted-foreground">{n.sub}</span></div>
						{out.map((e, k) => <p key={`o${k}`} className="mt-1">It <b>{e.label}</b> {label(map, e.to)}: <span className="text-muted-foreground">{e.crosses}</span></p>)}
						{inn.map((e, k) => <p key={`i${k}`} className="mt-1 text-muted-foreground">From {label(map, e.from)} ({e.label}): {e.crosses}</p>)}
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
		<div className="fixed inset-0 z-40 flex justify-end bg-black/40" role="dialog" aria-label={`Prompt for ${node.label}`} onClick={onClose}>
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
