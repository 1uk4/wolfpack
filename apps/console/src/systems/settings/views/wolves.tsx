import { friendlyLoadError } from "../../../shared/friendly-error";
"use client";
// Settings > Wolves: the memory model and the three tier models of one wolf, picked from the hub's catalog and saved to the pack with its etag.
// The hub refuses a model outside the catalog too; the menus only offer catalog models.
import { useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { loadOf, unwrap } from "../../../shared/query/hooks";
import { StateBlock } from "../../../shared/ui/page";
import { useModelCatalog, useUpdateWolf, useWolfEntry, useWolfNames } from "../hooks";
import { OfflineNote, SectionTitle, SelectBox, SettingsRow, useRowSaves } from "./controls";
import { SearchMenu, type MenuItem } from "./search-menu";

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
			<WolfModels key={name} name={name} models={catalog.load.data.models} />
		</div>
	);
}

function WolfModels({ name, models }: { name: string; models: { provider: string; id: string; label: string }[] }): ReactNode {
	const writes = useWritesEnabled();
	const saves = useRowSaves();
	const entryQ = useWolfEntry(name);
	const update = useUpdateWolf();
	const entry = { load: loadOf(entryQ), reload: entryQ.refresh };
	if (entry.load.status === "error") return <StateBlock kind="error" text={friendlyLoadError(entry.load.message, "this page")} onRetry={() => void entry.reload()} />;
	if (entry.load.status !== "ready") return <StateBlock kind="loading" text="Loading wolf…" />;
	const { etag, wolf } = entry.load.data;
	const memory = rec(rec(wolf.runtime).memory).model;
	const items = (provider: string | null): MenuItem[] => models.filter((m) => provider === null || m.provider === provider).map((m) => ({ key: m.id, label: m.label, search: `${m.provider} ${m.id}`, detail: m.provider, checked: false }));
	const save = (row: string, body: Record<string, unknown>) =>
		void saves.run(row, () => unwrap(update.run({ name, body, etag })));
	const label = (id: unknown) => (typeof id === "string" ? models.find((m) => m.id === id)?.label ?? id : "Default");
	return (
		<>
			<SettingsRow label="Memory model" hint="Memory uses an Anthropic model from the catalog." pending={saves.pending("Memory model")} error={saves.error("Memory model")}>
				<SearchMenu ariaLabel="Memory model" triggerLabel={label(memory)} placeholder="Search models…" items={items("anthropic")} disabled={!writes} onPick={(id) => save("Memory model", { runtime: { memory: { model: id } } })} />
			</SettingsRow>
			{TIERS.map((tier) => {
				const ref = rec(rec(wolf.tiers)[tier]);
				const provider = typeof ref.provider === "string" ? ref.provider : "anthropic";
				const row = `${tier[0]!.toUpperCase()}${tier.slice(1)} model`;
				return (
					<SettingsRow key={tier} label={row} hint={`Provider: ${provider}`} pending={saves.pending(row)} error={saves.error(row)}>
						<SearchMenu ariaLabel={row} triggerLabel={label(ref.model)} placeholder="Search models…" items={items(provider)} disabled={!writes} onPick={(id) => save(row, { tiers: { [tier]: { provider, model: id } } })} />
					</SettingsRow>
				);
			})}
		</>
	);
}
