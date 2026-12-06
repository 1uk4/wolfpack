import type { SettingsTab, SystemId, SystemManifest } from "../../../shared/manifest";

export const GENERAL_TAB = "general";
export interface TabEntry extends Pick<SettingsTab, "id" | "label" | "view"> {
	system?: SystemId;
}

/** Settings tabs of enabled systems by `order`, with General (the section list) last. */
export function settingsTabs(systems: readonly SystemManifest[], hidden: readonly SystemId[]): Pick<TabEntry, "id" | "label">[] {
	const off = new Set(hidden);
	const tabs = systems
		.filter((s) => s.required || !off.has(s.id))
		.flatMap((s) => s.settingsTabs ?? [])
		.sort((a, b) => a.order - b.order);
	return [...tabs.map(({ id, label }) => ({ id, label })), { id: GENERAL_TAB, label: "General" }];
}
