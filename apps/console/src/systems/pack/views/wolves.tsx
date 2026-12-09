"use client";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useWritesEnabled } from "../../../shared/app/app";
import { hashRoute } from "../../../shared/manifest";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import { Button, Chip, ConfirmButton, List, Row } from "../../../shared/ui/page";
import { useRestartWolf } from "../hooks";
import { usePutPrompt, useResetPrompt, useRetireWolfTo, useUpdateWolf, useWolf, useWolfPrompts, type PromptRow } from "../hooks";
import { filterByScope, PROMPT_SCOPES, sizeText, sourceText, type PromptScope } from "../model/wolf-prompt-scopes";
import { SettingsGroup } from "../../../shared/ui/settings-rows";
import { Notice } from "./notice";

const FIELD = "min-h-11 rounded-md border border-border bg-transparent px-2 text-sm";

/** One wolf: restart bar, colour, pack entry, prompts, retire. `#/pack?section=wolves&wolf=<name>`. */
export function WolfPage({ name, embedded = false }: { name: string; embedded?: boolean }): ReactNode {
	const q = useWolf(name);
	return (
		<div className={embedded ? "flex flex-col gap-4 py-3" : "flex flex-col gap-4 px-4 py-3"}>
			{embedded ? null : <a href={hashRoute("/pack", { section: "wolves" })} className="inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground"><ArrowLeft aria-hidden="true" className="size-4" /> Wolves</a>}
			{embedded ? null : <h2 className="text-lg font-medium">{name}</h2>}
			<QueryView load={loadOf(q)} loadingText="Loading wolf…" onRetry={q.refresh}>
				{(d) => (
					<>
						<RestartBar name={name} embedded={embedded} />
						<EntryPanel name={name} etag={d.etag} wolf={d.wolf} embedded={embedded} />
						<HostSettings embedded={embedded} />
						<PromptsPanel name={name} embedded={embedded} />
						<RetirePanel name={name} etag={d.etag} retired={d.wolf.status === "retired"} embedded={embedded} />
					</>
				)}
			</QueryView>
		</div>
	);
}

/** In Settings the page's actions live in the header bar (data-slot="settings-actions"): render into it once it is mounted, else inline. */
function Actions({ embedded, children }: { embedded: boolean; children: ReactNode }): ReactNode {
	const [slot, setSlot] = useState<Element | null>(null);
	useEffect(() => { if (embedded) setSlot(document.querySelector('[data-slot="settings-actions"]')); }, [embedded]);
	if (!embedded) return <div className="flex flex-wrap items-center gap-2">{children}</div>;
	return slot ? createPortal(children, slot) : null;
}

/** A titled inset card in Settings; the plain section elsewhere. */
function Card({ embedded, title, label, children }: { embedded: boolean; title: string; label: string; children: ReactNode }): ReactNode {
	if (!embedded) return <section aria-label={label} className="flex flex-col gap-2"><h3 className="text-sm font-medium">{title}</h3>{children}</section>;
	return <section aria-label={label}><SettingsGroup title={title}><div className="flex flex-col gap-2 p-3.5 text-sm">{children}</div></SettingsGroup></section>;
}

function RestartBar({ name, embedded }: { name: string; embedded: boolean }): ReactNode {
	const writes = useWritesEnabled();
	const restart = useNoticed(useRestartWolf());
	return (
		<>
			<Actions embedded={embedded}>
				<Button disabled={!writes || restart.busy} onClick={() => restart.run({ name }, `Restart sent to ${name}.`)}><RefreshCw aria-hidden="true" className="size-4" /> Restart</Button>
				{embedded ? null : <Notice notice={restart.notice} />}
			</Actions>
			{embedded ? <Notice notice={restart.notice} /> : null}
		</>
	);
}

function EntryPanel({ name, etag, wolf, embedded }: { name: string; etag: string; wolf: Record<string, unknown>; embedded: boolean }): ReactNode {
	const writes = useWritesEnabled();
	const update = useNoticed(useUpdateWolf());
	const persona = (wolf.persona ?? {}) as { color?: string; identity?: string };
	const color = useRef<HTMLInputElement>(null);
	return (
		<Card embedded={embedded} title="Pack entry" label="Pack entry">
			<p className="text-sm text-muted-foreground">Machine {String(wolf.machine ?? "?")} · {String(wolf.status ?? "active")}</p>
			<label className="flex flex-wrap items-center gap-2 text-sm">
				Colour
				<input aria-label="Colour" className={FIELD} defaultValue={persona.color ?? ""} ref={color} />
				<Button disabled={!writes || update.busy} onClick={() => update.run({ name, etag, body: { persona: { ...persona, color: color.current?.value ?? "" } } }, "Colour saved.")}>Save colour</Button>
			</label>
			<Notice notice={update.notice} />
		</Card>
	);
}

/** The wolf-host settings and model options have no v1 client op yet: shown, disabled, and named. */
function HostSettings({ embedded }: { embedded: boolean }): ReactNode {
	return (
		<Card embedded={embedded} title="Settings and models" label="Wolf settings">
			<p className="text-sm text-muted-foreground">Needs GET/PUT /v1/wolves/:name/settings (with If-Match and reveal) and a model options op; neither is in the v1 client yet.</p>
			<div className="flex flex-wrap gap-2">
				<Button disabled title="Needs the wolf settings op">Save settings</Button>
				<Button disabled title="Needs the wolf settings op">Reveal</Button>
			</div>
		</Card>
	);
}

function PromptsPanel({ name, embedded }: { name: string; embedded: boolean }): ReactNode {
	const q = useWolfPrompts(name);
	const [scope, setScope] = useState<PromptScope>("all");
	const [open, setOpen] = useState<string | null>(null);
	return (
		<Card embedded={embedded} title="Prompts" label="Prompts">
			<div className="flex flex-wrap gap-1">
				{PROMPT_SCOPES.map((s) => (
					<button key={s.key} type="button" aria-pressed={scope === s.key} className={`min-h-11 rounded-md border px-3 text-xs ${scope === s.key ? "border-foreground bg-accent" : "border-transparent text-muted-foreground"}`} onClick={() => setScope(s.key)}>{s.label}</button>
				))}
			</div>
			<QueryView load={loadOf(q)} loadingText="Loading prompts…" onRetry={q.refresh}>
				{(rows) => (
					<List label="Prompts">
						{filterByScope(rows, scope).map((p) => (
							<Row key={p.id} title={p.label} detail={sourceText(p)} status={<Chip tone={p.source === "override" ? "warn" : "idle"}>{p.source}</Chip>}>
								<Button onClick={() => setOpen(open === p.id ? null : p.id)}>{open === p.id ? "Close" : "Open"}</Button>
								{open === p.id && <PromptEditor name={name} p={p} />}
							</Row>
						))}
					</List>
				)}
			</QueryView>
		</Card>
	);
}

function PromptEditor({ name, p }: { name: string; p: PromptRow }): ReactNode {
	const writes = useWritesEnabled();
	const put = useNoticed(usePutPrompt());
	const reset = useNoticed(useResetPrompt());
	const box = useRef<HTMLTextAreaElement>(null);
	const [shown, setShown] = useState(p.text);
	const busy = put.busy || reset.busy;
	return (
		<div className="flex w-full flex-col gap-2">
			<textarea aria-label={`${p.label} text`} className="min-h-40 w-full rounded-md border border-border bg-transparent p-2 font-mono text-xs" key={shown} defaultValue={shown} readOnly={!p.editable} ref={box} />
			<p className="text-xs text-muted-foreground">{sizeText(shown)}</p>
			{p.editable && (
				<div className="flex flex-wrap gap-2">
					<Button disabled={!writes || busy} onClick={() => put.run({ name, id: p.id, text: box.current?.value ?? p.text, etag: p.etag }, "Prompt saved.")}>Save prompt</Button>
					{p.source === "override" && <ConfirmButton label="Reset" disabled={!writes || busy} onConfirm={() => reset.run({ name, id: p.id, etag: p.etag }, "Prompt reset to the built-in text.", (r) => setShown((r as PromptRow).text))} />}
				</div>
			)}
			<Notice notice={put.notice ?? reset.notice} />
		</div>
	);
}

function RetirePanel({ name, etag, retired, embedded }: { name: string; etag: string; retired: boolean; embedded: boolean }): ReactNode {
	const writes = useWritesEnabled();
	const retire = useNoticed(useRetireWolfTo());
	const to = useRef<HTMLInputElement>(null);
	const doRetire = () => retire.run({ name, etag, ...(to.current?.value.trim() ? { reassignTo: to.current.value.trim() } : {}) }, `${name} retired.`);
	if (retired) return <p className="text-sm text-muted-foreground">{name} is retired.</p>;
	return (
		<Card embedded={embedded} title="Retire" label="Retire">
			<div className="flex flex-wrap items-center gap-2">
				<input aria-label="Reassign work to" placeholder="Reassign work to (wolf)" className={FIELD} ref={to} />
				{embedded ? null : <ConfirmButton label="Retire" disabled={!writes || retire.busy} onConfirm={doRetire} />}
			</div>
			<Notice notice={retire.notice} />
			{embedded ? <Actions embedded><ConfirmButton label="Retire" disabled={!writes || retire.busy} onConfirm={doRetire} /></Actions> : null}
		</Card>
	);
}
