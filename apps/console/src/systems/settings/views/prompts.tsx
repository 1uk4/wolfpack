"use client";
// Settings > Prompts: a wolf's prompts. Editable ones get a text box (saved with the prompt's etag as If-Match) and a reset to the built-in text; the rest are read-only.
import { useRef, useState, type ReactNode } from "react";
import { useRuntime, useWritesEnabled } from "../../../shared/app/app";
import { useLoad } from "../../../shared/app/use-load";
import { Button, StateBlock } from "../../../shared/ui/page";
import { OfflineNote, SectionTitle, SelectBox, SettingsRow, useRowSaves } from "./controls";

interface PromptRow { id: string; group: string; label: string; editable: boolean; text: string; source: string; etag: string }

export function PromptsSection(): ReactNode {
	const rt = useRuntime();
	const writes = useWritesEnabled();
	const [picked, setPicked] = useState<string | null>(null);
	const list = useLoad("settings.prompt-wolves", async () => {
		try { return { wolves: (await rt.client.api.wolves.list()).items.map((w) => String((w as { name?: unknown }).name ?? "")).filter(Boolean) }; } catch (e) {
			if ((e as { code?: string } | null)?.code === "forbidden") return { wolves: null };
			throw e;
		}
	});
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
	const rt = useRuntime();
	const saves = useRowSaves();
	const { load, reload } = useLoad(`settings.prompts.${name}`, () => rt.client.api.wolves.listPrompts({ path: { name } }), { snapshot: false });
	if (load.status === "error") return <StateBlock kind="error" text={load.message} onRetry={() => void reload()} />;
	if (load.status !== "ready") return <StateBlock kind="loading" text="Loading prompts…" />;
	const prompts = load.data.prompts as PromptRow[];
	return (
		<>
			{prompts.map((p) => (
				<SettingsRow key={p.id} label={p.label} hint={`${p.group}${p.source === "override" ? " · edited" : ""}`} pending={saves.pending(p.id)} error={saves.error(p.id)}>
					{p.editable ? <PromptEditor p={p} writes={writes} onSave={(text) => saves.run(p.id, async () => { await rt.client.api.wolves.putPrompts({ path: { name, id: p.id }, body: { text } }, { ifMatch: p.etag }); await reload(); })} onReset={() => saves.run(p.id, async () => { await rt.client.api.wolves.resetPrompt({ path: { name, id: p.id } }, { ifMatch: p.etag }); await reload(); })} /> : <span className="max-w-xs truncate text-xs text-neutral-500">{p.text}</span>}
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

