"use client";
import { friendlyLoadError } from "../../../shared/friendly-error";
import { SettingsGroup } from "../../../shared/ui/settings-rows";
// Settings > Models: the hub's model catalog (GET /v1/models), read-only.
import type { ReactNode } from "react";
import { loadOf } from "../../../shared/query/hooks";
import { StateBlock } from "../../../shared/ui/page";
import { useModelCatalog } from "../hooks";
import { SettingsRow } from "./controls";

function windowText(n?: number): string | undefined {
	if (!n) return undefined;
	return n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1000)}k`;
}

export function ModelsSection(): ReactNode {
	const catalogQ = useModelCatalog();
	const catalog = { load: loadOf(catalogQ), reload: catalogQ.refresh };
	if (catalog.load.status !== "ready") {
		if (catalog.load.status === "error") return <StateBlock kind="error" text={friendlyLoadError(catalog.load.message, "this page")} onRetry={() => void catalog.reload()} />;
		return <StateBlock kind="loading" text="Loading models…" />;
	}
	return (
		<div className="pb-6">
			<SettingsGroup>
				{catalog.load.data.models.map((m) => (
					<SettingsRow key={m.id} label={m.label} hint={[m.provider, windowText(m.contextWindow)].filter(Boolean).join(" · ")}>
						<span className="text-xs text-muted-foreground">{m.free ? "free" : m.default ? "default" : ""}</span>
					</SettingsRow>
				))}
			</SettingsGroup>
		</div>
	);
}
