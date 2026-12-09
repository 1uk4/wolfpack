import type { SettingsSection, SystemId, SystemManifest } from "../../../shared/manifest";

export interface SectionEntry extends Pick<SettingsSection, "title" | "view"> {
	/** `<systemId>.<id>`: the value of `?section=`. */
	key: string;
	system: SystemId;
}

const DEFAULT_ORDER = 100;

/** The sections of every enabled system, ordered by `order` (ties keep system order). A hidden system adds none; a required one is never hidden. */
export function settingsSections(systems: readonly SystemManifest[], hidden: readonly SystemId[]): SectionEntry[] {
	const off = new Set(hidden);
	return systems
		.filter((s) => s.required || !off.has(s.id))
		.flatMap((s) => (s.settings ?? []).map((x) => ({ key: `${s.id}.${x.id}`, title: x.title, view: x.view, system: s.id, order: x.order ?? DEFAULT_ORDER })))
		.map((x, i) => ({ x, i }))
		.sort((a, b) => a.x.order - b.x.order || a.i - b.i)
		.map(({ x: { order: _order, ...entry } }) => entry);
}

export { PAGES, visiblePages, landingFor, dedupeExtras, wolfMarkColor, type PageDef, type Landing } from "./tabs";
