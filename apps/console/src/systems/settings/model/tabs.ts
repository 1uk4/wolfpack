// The Settings shell's page list: the sidebar groups, which pages an enabled-system set shows, the sidebar search, and where old addresses land.

import { effectiveWolfColor } from "../../../shared/wolf-color";

export interface PageDef {
	id: string;
	label: string;
	group: "main" | "prefs";
}

export const PAGES: readonly PageDef[] = [
	{ id: "pack", label: "Pack", group: "main" },
	{ id: "wolves", label: "Wolves", group: "main" },
	{ id: "how", label: "How it works", group: "main" },
	{ id: "connections", label: "Connections", group: "main" },
	{ id: "workspaces", label: "Workspaces & domains", group: "main" },
	{ id: "usage", label: "Usage", group: "main" },
	{ id: "appearance", label: "Appearance", group: "prefs" },
	{ id: "keyboard", label: "Keyboard", group: "prefs" },
	{ id: "pane-widths", label: "Pane widths", group: "prefs" },
	{ id: "graph", label: "Graph", group: "prefs" },
	{ id: "default-model", label: "Default model", group: "prefs" },
];

/** The pages to show: the Usage page needs the usage system's tab, so it goes with that system. */
export function visiblePages(tabIds: ReadonlySet<string>, query = ""): PageDef[] {
	const q = query.trim().toLowerCase();
	return PAGES.filter((p) => (p.id !== "usage" || tabIds.has("usage")) && (q === "" || p.label.toLowerCase().includes(q)));
}

/** System sections that repeat a built-in page (the graph contributes "Graph") are dropped so the sidebar lists each once. */
export function dedupeExtras<T extends { title: string }>(extras: readonly T[]): T[] {
	const own = new Set(PAGES.map((p) => p.label.toLowerCase()));
	return extras.filter((e) => !own.has(e.title.trim().toLowerCase()));
}

/** The colour key a wolf's mark shows: the same source as the chat-bar wolf switcher (its configured colour, else the automatic one). */
export function wolfMarkColor(name: string, color?: string | null): string {
	return effectiveWolfColor({ name, color });
}

export interface Landing {
	page: string;
	sub?: string;
}

const TAB_LANDING: Record<string, Landing> = {
	pack: { page: "pack" },
	updates: { page: "pack", sub: "updates" },
	usage: { page: "usage" },
	workspace: { page: "workspaces" },
	general: { page: "appearance" },
};

const SECTION_LANDING: Record<string, Landing> = {
	"settings.appearance": { page: "appearance" },
	"settings.keyboard": { page: "keyboard" },
	"settings.pane-widths": { page: "pane-widths" },
	"settings.models": { page: "default-model" },
	"settings.wolves": { page: "wolves" },
	"settings.prompts": { page: "how", sub: "prompts" },
	"settings.hub": { page: "pack", sub: "hub" },
};

/** Where an old `?tab=` or `?section=` address lands in the new shell, or null when it names nothing known. */
export function landingFor(tab: string | null, section: string | null): Landing | null {
	return (tab ? TAB_LANDING[tab] : undefined) ?? (section ? SECTION_LANDING[section] : undefined) ?? null;
}
