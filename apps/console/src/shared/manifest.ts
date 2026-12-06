import type { ComponentType } from "react";

/** The eleven systems of the new console (13-console.md §2). */
export const SYSTEM_IDS = [
	"workspace",
	"work",
	"pack",
	"thread",
	"memory",
	"knowledge",
	"usage",
	"graph",
	"activity",
	"settings",
	"updates",
] as const;
export type SystemId = (typeof SYSTEM_IDS)[number];

/** A hash-route path such as "/work". The address a user sees is `#/work` (see hashRoute). */
export interface RouteDef {
	/** Unique inside the system; nav and palette entries point at it. */
	id: string;
	path: string;
	title: string;
	/** The page. Absent: the shell shows its empty placeholder page (Thread until F13). */
	view?: ComponentType;
	/** Icon of the pane header and tab. */
	icon?: ComponentType<{ className?: string }>;
	/** How the page sits in a pane. Absent: the shell decides. */
	pane?: PaneSizing;
	/** Where links clicked inside this page open: "other" (default) opens in the other pane, "self" navigates the same pane. */
	linkTarget?: "other" | "self";
	/** Header parts the page declares (placeholder; the pane header task fills in the behaviour). */
	header?: PaneHeaderDecl;
}

export interface PaneSizing {
	width: { px: number } | { ratio: number };
	min?: number;
	max?: number;
}

/** Component refs for the pane header; all optional. */
export interface PaneHeaderDecl {
	status?: ComponentType;
	actions?: ComponentType;
	secondRow?: ComponentType;
}

/** The four sidebar groups of the nav regroup (decision 0115). */
export type NavGroup = "threads" | "work" | "knowledge" | "settings";

export interface NavEntry {
	label: string;
	icon: ComponentType<{ className?: string }>;
	/** A RouteDef id of this system. */
	route: string;
	/** "bar": shown in the phone bottom bar. Otherwise it sits in the phone's More sheet. The desktop sidebar lists every entry. */
	phone?: "bar";
	/** The nav group this entry belongs to. Not rendered yet. */
	group?: NavGroup;
}

/** What a panel view receives (the docked Knowledge panel hosts one view per plugin as a tab). */
export interface PanelViewProps {
	focusNode?: string;
	onFocusNode?(id: string): void;
}

/** An optional tab a system contributes to the docked panel of its group. Not rendered yet. */
export interface PanelView {
	id: string;
	label: string;
	icon?: ComponentType<{ className?: string }>;
	view: ComponentType<PanelViewProps>;
	order?: number;
}

export interface PaletteEntry {
	id: string;
	label: string;
	route: string;
}

/** A topic another system subscribes to, which this system reads (Graph reads pack.activity). */
export interface TopicDependency {
	system: SystemId;
	topic: string;
}

/**
 * A section a system adds to the Settings page. The Settings page lists the sections of every enabled system, in `order`
 * (default 100, ties keep system order), and hosts one at `#/settings?section=<systemId>.<id>`.
 */
export interface SettingsSection {
	/** Unique inside the system. The address uses `<systemId>.<id>`. */
	id: string;
	title: string;
	order?: number;
	view: ComponentType;
}

/** A tab of the Settings page (`?tab=<id>`). The view draws no page title when `embedded`. Hidden with the system. */
export interface SettingsTab {
	id: string;
	label: string;
	order: number;
	view: ComponentType<{ embedded?: boolean }>;
}

export type RouteHelpers = Record<string, (...args: string[]) => string>;

/** What a ring on the map can name (the graph overlay resolves the target against the live graph). */
export interface GraphHighlight {
	nodeId?: string;
	target?: { kind: string; id: string; domain?: string };
	wolf?: string;
	/** The KB log's hover: a flying topic and / or the curator to ring. */
	topicId?: string;
	curator?: boolean;
}

/** The small host API the graph hands to a view a system contributes to one of its slots. A system never imports graph code: this is the whole contract. */
export interface GraphSlotHost {
	/** The live overlay settings of this device (Activity: the Live and Memory switches, the private view). */
	settings: { live: { enabled: boolean; memory: boolean }; privateView: boolean };
	/** Ring a node, a target or a wolf on the map; null clears it. */
	highlight(h: GraphHighlight | null): void;
	/** Fly the camera to nodes (ids as drawn). False when none of them is on the map. */
	flyTo(ids: readonly string[], animate?: boolean): boolean;
	/** Which of these node ids are on the map now. */
	nodesOnMap(ids: readonly string[]): Set<string>;
	/** The wolf names of the pack graph. */
	wolves: readonly string[];
}

/**
 * Slots a system can contribute a view to (decision 0101). Graph renders every enabled system view of its slots and never imports the contributor.
 * "graph.overlay": a layer over the map; "graph.toolbar": a button in the map toolbar row.
 */
export interface SlotProps {
	"graph.overlay": { host: GraphSlotHost };
	"graph.toolbar": { host: GraphSlotHost };
	/** The thread's right-hand Status aside (Memory). The Thread page renders `useSlotViews(prefs, "thread.aside")` beside the transcript and never imports the contributor. */
	"thread.aside": { wolf: string; threadId: string; embedded?: boolean };
	/**
	 * A reader body of the Thread viewer panel. Work and Knowledge contribute one each: the component declares the kind it reads with a static
	 * `readerKind` ("work" or "kb"). It shows the item without page chrome, reports its title through `onTitle` and pushes a linked item with `onOpen`.
	 */
	"viewer.reader": { kind: string; id: string; onTitle(title: string): void; onOpen(d: { kind: string; id: string }): void };
	/** The floating bar's paged ask sheet (Thread contributes it). The bar renders `useSlotViews(prefs, "chatbar.ask")` above its composer and never imports the contributor. */
	"chatbar.ask": { wolf: string; threadId: string };
	/** The floating bar's per-thread controls (model tier, Auto-ship; Thread contributes them). The bar renders them beside its field and never imports the contributor. */
	"chatbar.controls": { wolf: string; threadId: string };
}
export type SlotName = keyof SlotProps;
export type SlotViews = { [S in SlotName]?: ComponentType<SlotProps[S]> };

/**
 * What a system registers with the shell. Switching a system off hides its nav and palette entries and stops its
 * `topics`, except a topic that an enabled system lists in `consumes`. Its routes still resolve.
 */
export interface SystemManifest<L extends RouteHelpers = RouteHelpers> {
	id: SystemId;
	label: string;
	/** Required systems cannot be switched off. */
	required: boolean;
	routes: readonly RouteDef[];
	/** Route helpers: other systems build cross-links with these and never import this system's folders. */
	links: L;
	nav: readonly NavEntry[];
	palette: readonly PaletteEntry[];
	/** SSE topics this system subscribes to. */
	topics: readonly string[];
	/** Topics of other systems this system reads. */
	consumes: readonly TopicDependency[];
	/** Views this system contributes to other systems slots (shown while this system is on). */
	slots: SlotViews;
	/** Sections this system adds to the Settings page. Hidden with the system. */
	settings?: readonly SettingsSection[];
	/** Tabs this system adds to the Settings page. */
	settingsTabs?: readonly SettingsTab[];
	/** A tab in the docked panel of the nav group. */
	panel?: PanelView;
}

export function defineSystem<L extends RouteHelpers>(
	manifest: Omit<SystemManifest<L>, "palette" | "topics" | "consumes" | "slots"> &
		Partial<Pick<SystemManifest<L>, "palette" | "topics" | "consumes" | "slots">>,
): SystemManifest<L> {
	return { palette: [], topics: [], consumes: [], slots: {}, ...manifest };
}

/** A hash-route address: hashRoute("/work", { id: "alpha" }) is "#/work?id=alpha". Dynamic pages use query routes. */
export function hashRoute(path: string, query?: Record<string, string>): string {
	const qs = query && Object.keys(query).length > 0 ? `?${new URLSearchParams(query).toString()}` : "";
	return `#${path}${qs}`;
}
