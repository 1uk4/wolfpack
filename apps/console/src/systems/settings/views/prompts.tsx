"use client";
// Settings > Prompts: a wolf's prompts. Editable ones get a text box (saved with the prompt's etag as If-Match) and a reset to the built-in text; the rest are read-only.
import { useMemo, useRef, useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { loadOf, unwrap } from "../../../shared/query/hooks";
import { hashRoute } from "../../../shared/manifest";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import { Button, StateBlock } from "../../../shared/ui/page";
import { useHubSettings, useResetPrompt, useSavePrompt, useWolfNames, useWolfPrompts } from "../hooks";
import { buildGraphs, parsePromptsUrl, PROMPT_TABS, type FlowRow, type GraphKey, type PromptGraph } from "../model/prompt-graphs";
import { PromptGraphCanvas } from "./prompt-graph";
import { OfflineNote, SectionTitle, SelectBox, SettingsRow, useRowSaves } from "./controls";

interface PromptRow { id: string; group: string; label: string; editable: boolean; text: string; source: string; etag: string }

export function PromptsSection(): ReactNode {
	const writes = useWritesEnabled();
	const [picked, setPicked] = useState<string | null>(null);
	const names = useWolfNames();
	const list = { load: loadOf(names), reload: names.refresh };
	if (list.load.status === "error") return <StateBlock kind="error" text={list.load.message} onRetry={() => void list.reload()} />;
	if (list.load.status !== "ready") return <StateBlock kind="loading" text="Loading wolves…" />;
	const wolves = list.load.data.wolves;
	if (wolves === null) return <StateBlock kind="empty" text="Only the owner can change prompts." />;
	if (wolves.length === 0) return <StateBlock kind="empty" text="No wolves in this pack yet." />;
	const name = picked && wolves.includes(picked) ? picked : wolves[0]!;
	return (
		<div className="pb-6">
			<OfflineNote offline={!writes} />
			<SectionTitle>Prompts</SectionTitle>
			<SettingsRow label="Wolf">
				<SelectBox label="Wolf" value={name} options={wolves.map((w) => ({ value: w, label: w }))} onChange={setPicked} />
			</SettingsRow>
			<WolfPrompts key={name} name={name} writes={writes} />
		</div>
	);
}

function WolfPrompts({ name, writes }: { name: string; writes: boolean }): ReactNode {
	const saves = useRowSaves();
	const q = useWolfPrompts(name);
	const save = useSavePrompt();
	const reset = useResetPrompt();
	const load = loadOf(q);
	if (load.status === "error") return <StateBlock kind="error" text={load.message} onRetry={() => void q.refresh()} />;
	if (load.status !== "ready") return <StateBlock kind="loading" text="Loading prompts…" />;
	return <PromptGraphs name={name} prompts={load.data.prompts as PromptRow[]} writes={writes} saves={saves} save={save} reset={reset} />;
}

/** The graph tabs, the canvas for the picked one, and under it the prompts of the picked node (editable ones get an editor). */
function PromptGraphs({ name, prompts, writes, saves, save, reset }: { name: string; prompts: PromptRow[]; writes: boolean; saves: ReturnType<typeof useRowSaves>; save: ReturnType<typeof useSavePrompt>; reset: ReturnType<typeof useResetPrompt> }): ReactNode {
	const hub = useHubSettings();
	const hubLoad = loadOf(hub);
	const hubPrompts = hubLoad.status === "ready" ? ((hubLoad.data.settings as { prompts?: FlowRow[] } | null)?.prompts ?? null) : null;
	const graphs = useMemo(() => buildGraphs(prompts as FlowRow[], hubPrompts), [prompts, hubPrompts]);
	const query = useHashQuery();
	const url = parsePromptsUrl(query.toString());
	const tab = url.graph;
	const node = url.node ?? null;
	/** Graph and node live in the address (?graph=	const [tab, setTab] = useState<GraphKey>("system");node=), next to ?section=; the default graph adds nothing. */
	const go = (graph: GraphKey, n: string | null): void => {
		const q: Record<string, string> = {};
		query.forEach((v, k) => { if (k !== "graph" && k !== "node") q[k] = v; });
		if (graph !== "system") q.graph = graph;
		if (n) q.node = n;
		goTo(hashRoute("/settings", q));
	};
	const graph: PromptGraph = graphs.find((g) => g.key === tab) ?? graphs[0]!;
	const picked = graph.nodes.find((n) => n.id === node) ?? graph.nodes.find((n) => n.ids.length > 0) ?? null;
	const byId = new Map<string, PromptRow>([...prompts.map((p) => [p.id, p] as const), ...(hubPrompts ?? []).map((h) => [`hub:${h.id}`, { ...h, source: "default", etag: "" } as PromptRow] as const)]);
	const shown = (picked?.ids ?? []).map((id) => byId.get(id)).filter((p): p is PromptRow => p !== undefined);
	const chips = (
		<div className="flex min-w-0 gap-1 overflow-x-auto" role="tablist" aria-label="Prompt graphs">
			{PROMPT_TABS.map((t) => (
				<button key={t.key} type="button" role="tab" aria-selected={t.key === graph.key} onClick={() => go(t.key, null)} className="inline-flex min-h-11 shrink-0 items-center rounded-md px-3 text-sm hover:bg-neutral-500/10 aria-selected:bg-neutral-500/15 aria-selected:font-medium">{t.title}</button>
			))}
		</div>
	);
	return (
		<>
			<div className="h-96 px-4"><PromptGraphCanvas graph={graph} selected={picked?.id ?? null} onSelect={(id) => go(graph.key, id)} toolbar={chips} /></div>
			{picked?.note ? <p className="px-4 pt-2 text-xs text-neutral-500">{picked.note}</p> : null}
			{shown.map((p) => (
				<SettingsRow key={p.id} label={p.label} hint={`${p.group}${p.source === "override" ? " · edited" : ""}`} pending={saves.pending(p.id)} error={saves.error(p.id)}>
					{p.editable ? <PromptEditor p={p} writes={writes} onSave={(text) => saves.run(p.id, () => unwrap(save.run({ name, id: p.id, text, etag: p.etag })))} onReset={() => saves.run(p.id, () => unwrap(reset.run({ name, id: p.id, etag: p.etag })))} /> : <span className="max-w-xs truncate text-xs text-neutral-500">{p.text}</span>}
				</SettingsRow>
			))}
		</>
	);
}

// TODO(F17b form): use F17b's text area once that branch merges. Uncontrolled: the text is read when Save is pressed.
function PromptEditor({ p, writes, onSave, onReset }: { p: PromptRow; writes: boolean; onSave: (text: string) => Promise<void>; onReset: () => Promise<void> }): ReactNode {
	const area = useRef<HTMLTextAreaElement>(null);
	return (
		<div className="flex w-full flex-col gap-2">
			<textarea ref={area} aria-label={`${p.label} text`} defaultValue={p.text} rows={5} disabled={!writes} className="min-h-11 w-full rounded-md border border-neutral-500/30 bg-transparent p-2 text-sm disabled:opacity-50" />
			<div className="flex gap-2">
				<Button label={`Save ${p.label}`} disabled={!writes} onClick={() => void onSave(area.current?.value ?? p.text)}>Save</Button>
				{p.source === "override" ? <Button disabled={!writes} onClick={() => void onReset()}>Reset to built-in</Button> : null}
			</div>
		</div>
	);
}

