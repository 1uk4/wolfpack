"use client";
// Settings > Hub: the hub's version, minimum client and which secrets are set (never a value). Read-only: the hub has no settings write yet.
import type { ReactNode } from "react";
import { useRuntime } from "../../../shared/app/app";
import { useLoad } from "../../../shared/app/use-load";
import { StateBlock } from "../../../shared/ui/page";
import { SectionTitle, SettingsRow } from "./controls";

/** Flattens the hub's config into `path -> set / not set` for secrets (`{ set }` leaves) and the plain value for the rest. */
function configRows(config: Record<string, unknown>, prefix = ""): { path: string; value: string }[] {
	return Object.entries(config).flatMap(([k, v]) => {
		const path = prefix ? `${prefix}.${k}` : k;
		if (v && typeof v === "object" && !Array.isArray(v)) {
			const o = v as Record<string, unknown>;
			if (typeof o.set === "boolean" && Object.keys(o).length === 1) return [{ path, value: o.set ? "set" : "not set" }];
			return configRows(o, path);
		}
		return [{ path, value: typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : "…" }];
	});
}

export function HubSection(): ReactNode {
	const rt = useRuntime();
	const { load, reload } = useLoad("settings.hub", async () => {
		try { return { settings: await rt.client.api.settings.get() }; } catch (e) {
			if ((e as { code?: string } | null)?.code === "forbidden") return { settings: null };
			throw e;
		}
	});
	if (load.status === "error") return <StateBlock kind="error" text={load.message} onRetry={() => void reload()} />;
	if (load.status !== "ready") return <StateBlock kind="loading" text="Loading hub settings…" />;
	const s = load.data.settings;
	if (!s) return <StateBlock kind="empty" text="Only the owner can see hub settings." />;
	return (
		<div className="pb-6">
			<SectionTitle>Hub</SectionTitle>
			<p className="px-4 pt-1 text-xs text-neutral-500">Hub settings are read-only here. They are changed in the pack file on the hub.</p>
			<SettingsRow label="Version"><span className="text-sm">{s.version}</span></SettingsRow>
			<SettingsRow label="Minimum client"><span className="text-sm">{s.minClientVersion ?? "none"}</span></SettingsRow>
			{configRows(s.config).map((r) => (
				<SettingsRow key={r.path} label={r.path}><span className="text-sm">{r.value}</span></SettingsRow>
			))}
		</div>
	);
}
