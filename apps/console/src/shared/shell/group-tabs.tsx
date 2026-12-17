"use client";
// The tab strip of a nav group: every system whose nav entry sits in the group is a tab (link to its route). The system named like the group
// (Work) comes first and reads "Items". The sidebar keeps one link per group; this is how the other pages of the group are reached.
import type { ReactNode } from "react";
import type { NavGroup, SystemManifest } from "../manifest";
import { Tabs } from "../ui/page";
import { useSystems } from "./systems-context";

export interface GroupTab {
	id: string;
	label: string;
	href: string;
}

/** The tabs of `group` in order: the group's own system first (as "Items"), then the others in manifest order. */
export function groupTabs(systems: readonly SystemManifest[], group: NavGroup): GroupTab[] {
	const tabs = systems.flatMap((s) =>
		s.nav.flatMap((n) => {
			const r = s.routes.find((x) => x.id === n.route);
			return n.group === group && r ? [{ own: s.id === group, tab: { id: n.route, label: s.id === group ? "Items" : n.label, href: `#${r.path}` } }] : [];
		}),
	);
	return [...tabs.filter((t) => t.own), ...tabs.filter((t) => !t.own)].map((t) => t.tab);
}

/** The strip for `group`, `current` being the route id of the page showing it. Nothing when the group has a single page. */
export function GroupTabs({ group, current }: { group: NavGroup; current: string }): ReactNode {
	const items = groupTabs(useSystems().systems, group);
	if (items.length < 2) return null;
	return <Tabs label={`${group} pages`} items={items} current={current} />;
}
