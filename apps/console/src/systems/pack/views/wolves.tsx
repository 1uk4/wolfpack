"use client";
import type { PromptView } from "@wolfpack/protocol";
import { ArrowLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useWritesEnabled } from "../../../shared/app/app";
import { hashRoute } from "../../../shared/manifest";
import { friendlyLoadError } from "../../../shared/friendly-error";
import { loadOf, unwrap, useNoticed, type Load } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import { Button, ConfirmButton } from "../../../shared/ui/page";
import { useRestartWolf } from "../hooks";
import { usePutPrompt, useResetPrompt, useRetireWolfTo, useUpdateWolf, useWolf, useWolfPrompts } from "../hooks";
import { estimateTokens } from "../../../shared/ui/prompt-text";
import { PromptReader, PromptSheet, tk } from "../../../shared/ui/prompt-reader";
import { filterByScope, PROMPT_SCOPES, promptScope, type PromptScope } from "../model/wolf-prompt-scopes";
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

/** The load with its error text replaced by one plain line (no route text or schema errors). */
function friendly<T>(load: Load<T>, err: unknown): Load<T> {
	return load.status === "error" ? { status: "error", message: friendlyLoadError((err ?? load.message) as Parameters<typeof friendlyLoadError>[0], "prompt texts") } : load;
}

function PromptsPanel({ name, embedded }: { name: string; embedded: boolean }): ReactNode {
	const q = useWolfPrompts(name);
	const put = usePutPrompt();
	const reset = useResetPrompt();
	const [scope, setScope] = useState<PromptScope>("all");
	const [open, setOpen] = useState<string | null>(null);
	return (
		<Card embedded={embedded} title="Prompts" label="Prompts">
			<div role="tablist" aria-label="Prompt scope" className="inline-flex w-fit max-w-full overflow-x-auto rounded-lg border border-border p-0.5">
				{PROMPT_SCOPES.map((s) => (
					<button key={s.key} type="button" role="tab" aria-selected={scope === s.key} className="min-h-11 shrink-0 rounded-md px-3 text-sm aria-selected:bg-accent aria-selected:font-medium md:min-h-8" onClick={() => setScope(s.key)}>{s.label}</button>
				))}
			</div>
			<QueryView load={friendly(loadOf(q), q.error)} loadingText="Loading prompts…" onRetry={q.refresh}>
				{(rows) => {
					const shown = filterByScope(rows, scope);
					const openRow = rows.find((r) => r.id === open) ?? null;
					return (
						<>
							<ul aria-label="Prompts" className="flex flex-col">
								{shown.map((p) => (
									<li key={p.id} className="border-t border-border first:border-t-0">
										<button type="button" onClick={() => setOpen(p.id)} className="flex min-h-11 w-full items-center gap-3 px-1 py-2 text-left text-sm hover:bg-accent">
											<span className="min-w-0 flex-1 truncate font-medium">{p.label}</span>
											<span className="shrink-0 rounded bg-accent px-1.5 text-[10px] uppercase text-muted-foreground">{promptScope(p.id)}</span>
											<span className="shrink-0 text-xs text-muted-foreground">{tk(estimateTokens(p.text))}</span>
											<ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
										</button>
									</li>
								))}
							</ul>
							{openRow ? (
								<PromptSheet title={openRow.label} label={`Prompt ${openRow.label}`} onClose={() => setOpen(null)}>
									<PromptReader key={openRow.id} p={openRow as unknown as PromptView} canEdit={openRow.editable} onSave={(text) => unwrap(put.run({ name, id: openRow.id, text, etag: openRow.etag }))} onReset={() => unwrap(reset.run({ name, id: openRow.id, etag: openRow.etag }))} />
								</PromptSheet>
							) : null}
						</>
					);
				}}
			</QueryView>
		</Card>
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
