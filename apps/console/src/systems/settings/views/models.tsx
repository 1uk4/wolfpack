import { friendlyLoadError } from "../../../shared/friendly-error";
import { SettingsGroup } from "../../../shared/ui/settings-rows";
"use client";
// Settings > Models: the hub's model catalog (GET /v1/models) and the new-session default model, stored as `defaultModel` in `console.settings`.
import { useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { loadOf, unwrap } from "../../../shared/query/hooks";
import { StateBlock } from "../../../shared/ui/page";
import { useConsoleSettings, useModelCatalog, useSaveSetting } from "../hooks";
import { OfflineNote, SettingsRow, useRowSaves } from "./controls";
import { SearchMenu, type MenuItem } from "./search-menu";

const ROW = "New-session default model";

function windowText(n?: number): string | undefined {
	if (!n) return undefined;
	return n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1000)}k`;
}

export function ModelsSection(): ReactNode {
	const writes = useWritesEnabled();
	const catalogQ = useModelCatalog();
	const storedQ = useConsoleSettings();
	const saveSetting = useSaveSetting();
	const catalog = { load: loadOf(catalogQ), reload: catalogQ.refresh };
	const stored = { load: loadOf(storedQ), reload: storedQ.refresh };
	const [picked, setPicked] = useState<string | null>(null);
	const saves = useRowSaves();
	if (catalog.load.status !== "ready" || stored.load.status !== "ready") {
		if (catalog.load.status === "error") return <StateBlock kind="error" text={friendlyLoadError(catalog.load.message, "this page")} onRetry={() => void catalog.reload()} />;
		if (stored.load.status === "error") return <StateBlock kind="error" text={friendlyLoadError(stored.load.message, "this page")} onRetry={() => void stored.reload()} />;
		return <StateBlock kind="loading" text="Loading models…" />;
	}
	const models = catalog.load.data.models;
	const catalogDefault = models.find((m) => m.default)?.id ?? models[0]?.id ?? null;
	const raw = stored.load.data.defaultModel;
	const current = picked ?? (typeof raw === "string" && raw !== "" ? raw : catalogDefault);
	const known = models.find((m) => m.id === current);
	const items: MenuItem[] = models.map((m) => ({
		key: m.id,
		label: m.label,
		search: `${m.provider} ${m.id}`,
		tag: m.free ? "free" : m.default ? "default" : undefined,
		detail: [m.provider, windowText(m.contextWindow)].filter(Boolean).join(" · "),
		checked: m.id === current,
	}));
	return (
		<div className="pb-6">
			<OfflineNote offline={!writes} />
			<SettingsGroup>
			<SettingsRow label={ROW} hint={catalog.load.asOf ? `Saved list as of ${catalog.load.asOf}` : "Used when a new session starts."} pending={saves.pending(ROW)} error={saves.error(ROW)}>
				<SearchMenu
					ariaLabel={ROW}
					triggerLabel={known ? known.label : current ? <>{current} <span className="text-xs text-red-600 dark:text-red-400">unavailable</span></> : "None"}
					placeholder="Search models…"
					items={items}
					disabled={!writes}
					onPick={(id) => void saves.run(ROW, async () => { const next = await unwrap(saveSetting.run({ key: "defaultModel", value: id })); setPicked(typeof next.defaultModel === "string" ? next.defaultModel : id); })}
				/>
			</SettingsRow>
			</SettingsGroup>
		</div>
	);
}
