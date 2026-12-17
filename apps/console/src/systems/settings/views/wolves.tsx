"use client";
import { friendlyLoadError } from "../../../shared/friendly-error";
// Settings > Wolves: the memory model and the three tier models of one wolf, picked from the hub's catalog and saved to the pack with its etag.
// The hub refuses a model outside the catalog too; the menus only offer catalog models.
import { useState, type ReactNode } from "react";
import type { ModelRow } from "@wolfpack/protocol";
import { useWritesEnabled } from "../../../shared/app/app";
import { loadOf, unwrap } from "../../../shared/query/hooks";
import { StateBlock } from "../../../shared/ui/page";
import { useModelCatalog } from "../../thread/hooks";
import { ModelPicker } from "../../../shared/chat-bar/model-picker";
import { ChevronDown } from "lucide-react";
import { useIsWide } from "../../../shared/ui/use-media";
import { useUpdateWolf, useWolfEntry, useWolfNames } from "../hooks";
import { OfflineNote, SectionTitle, SelectBox, SettingsRow, useRowSaves } from "./controls";

const TIERS = ["main", "smart", "fast"] as const;
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

export function WolvesSection(): ReactNode {
	const writes = useWritesEnabled();
	const [picked, setPicked] = useState<string | null>(null);
	const names = useWolfNames();
	const list = { load: loadOf(names), reload: names.refresh };
	const catalogQ = useModelCatalog();
	const catalog = { load: loadOf(catalogQ), reload: catalogQ.refresh };
	if (list.load.status === "error") return <StateBlock kind="error" text={friendlyLoadError(list.load.message, "this page")} onRetry={() => void list.reload()} />;
	if (catalog.load.status === "error") return <StateBlock kind="error" text={friendlyLoadError(catalog.load.message, "this page")} onRetry={() => void catalog.reload()} />;
	if (list.load.status !== "ready" || catalog.load.status !== "ready") return <StateBlock kind="loading" text="Loading wolves…" />;
	const wolves = list.load.data.wolves;
	if (wolves === null) return <StateBlock kind="empty" text="Only the owner can change wolf settings." />;
	if (wolves.length === 0) return <StateBlock kind="empty" text="No wolves in this pack yet." />;
	const name = picked && wolves.includes(picked) ? picked : wolves[0]!;
	return (
		<div className="pb-6">
			<OfflineNote offline={!writes} />
			<SectionTitle>Wolves</SectionTitle>
			<SettingsRow label="Wolf">
				<SelectBox label="Wolf" value={name} options={wolves.map((w) => ({ value: w, label: w }))} onChange={setPicked} />
			</SettingsRow>
			<WolfModels key={name} name={name} models={catalog.load.data} />
		</div>
	);
}

function WolfModels({ name, models }: { name: string; models: ModelRow[] }): ReactNode {
	const writes = useWritesEnabled();
	const saves = useRowSaves();
	const entryQ = useWolfEntry(name);
	const update = useUpdateWolf();
	const entry = { load: loadOf(entryQ), reload: entryQ.refresh };
	if (entry.load.status === "error") return <StateBlock kind="error" text={friendlyLoadError(entry.load.message, "this page")} onRetry={() => void entry.reload()} />;
	if (entry.load.status !== "ready") return <StateBlock kind="loading" text="Loading wolf…" />;
	const { etag, wolf } = entry.load.data;
	const memory = rec(rec(wolf.runtime).memory).model;
	const save = (row: string, body: Record<string, unknown>) =>
		void saves.run(row, () => unwrap(update.run({ name, body, etag })));
	const phone = !useIsWide();
	const label = (id: unknown) => (typeof id === "string" ? models.find((m) => m.id === id)?.label ?? id : "Default");
	const picker = (row: string, current: unknown, provider: unknown, onPick: (m: { provider: string; id: string }) => void) => (
		<ModelPicker
			models={models}
			value={typeof current === "string" ? { provider: typeof provider === "string" ? provider : models.find((m) => m.id === current)?.provider ?? "", id: current } : null}
			onChange={(m) => { if (m) onPick(m); }}
			phone={phone}
			disabled={!writes}
			trigger={({ open, toggle }) => (
				<button type="button" aria-label={row} aria-haspopup="dialog" aria-expanded={open} disabled={!writes} onClick={toggle} className="flex min-h-11 w-48 items-center justify-between gap-2 rounded-md border border-border bg-transparent px-2 text-sm disabled:opacity-50 md:min-h-9">
					<span className="truncate">{label(current)}</span>
					<ChevronDown aria-hidden className="size-4 shrink-0" />
				</button>
			)}
		/>
	);
	return (
		<>
			<SettingsRow label="Memory model" hint="Memory uses a model from the catalog." pending={saves.pending("Memory model")} error={saves.error("Memory model")}>
				{picker("Memory model", memory, undefined, (m) => save("Memory model", { runtime: { memory: { model: m.id } } }))}
			</SettingsRow>
			{TIERS.map((tier) => {
				const ref = rec(rec(wolf.tiers)[tier]);
				const provider = typeof ref.provider === "string" ? ref.provider : "anthropic";
				const row = `${tier[0]!.toUpperCase()}${tier.slice(1)} model`;
				return (
					<SettingsRow key={tier} label={row} hint={`Provider: ${provider}`} pending={saves.pending(row)} error={saves.error(row)}>
						{picker(row, ref.model, provider, (m) => save(row, { tiers: { [tier]: { provider: m.provider, model: m.id } } }))}
					</SettingsRow>
				);
			})}
		</>
	);
}
