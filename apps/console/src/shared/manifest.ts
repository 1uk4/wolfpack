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
}

export interface NavEntry {
	label: string;
	icon: ComponentType<{ className?: string }>;
	/** A RouteDef id of this system. */
	route: string;
	/** "bar": shown in the phone bottom bar. Otherwise it sits in the phone's More sheet. The desktop sidebar lists every entry. */
	phone?: "bar";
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

export type RouteHelpers = Record<string, (...args: string[]) => string>;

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
	/** Sections this system adds to the Settings page. Hidden with the system. */
	settings?: readonly SettingsSection[];
}

export function defineSystem<L extends RouteHelpers>(
	manifest: Omit<SystemManifest<L>, "palette" | "topics" | "consumes"> &
		Partial<Pick<SystemManifest<L>, "palette" | "topics" | "consumes">>,
): SystemManifest<L> {
	return { palette: [], topics: [], consumes: [], ...manifest };
}

/** A hash-route address: hashRoute("/work", { id: "alpha" }) is "#/work?id=alpha". Dynamic pages use query routes. */
export function hashRoute(path: string, query?: Record<string, string>): string {
	const qs = query && Object.keys(query).length > 0 ? `?${new URLSearchParams(query).toString()}` : "";
	return `#${path}${qs}`;
}
