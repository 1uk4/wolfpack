"use client";
import { ChevronLeft } from "lucide-react";
import type { ReactNode } from "react";
import { hashRoute } from "../../../shared/manifest";
import { useSystems } from "../../../shared/shell/systems-context";
import { useHashQuery } from "../../../shared/shell/route-seam";
import { useHasPaneHeader } from "../../../shared/panes/pane-header";
import { PageHeader, StateBlock } from "../../../shared/ui/page";
import { Tabs as TabRow } from "../../../shared/ui/tabs";
import { GENERAL_TAB, settingsSections, settingsTabs } from "../model";

/**
 * The Settings page: `#/settings?section=<systemId>.<id>`. The section list sits beside the content on desktop. On a phone the list comes first
 * and a tap opens the section, with a back link. With no `section` the desktop shows the first section.
 */
export function SettingsPage(): ReactNode {
	const { systems: all, hidden: off } = useSystems();
	const tabs = settingsTabs(all, off);
	const asked = useHashQuery().get("tab");
	const tab = tabs.find((t) => t.id === asked)?.id ?? GENERAL_TAB;
	const Embedded = all.flatMap((s) => s.settingsTabs ?? []).find((t) => t.id === tab)?.view;
	const inPane = useHasPaneHeader();
	const go = (id: string) => { window.location.hash = hashRoute("/settings", { tab: id }); };
	return (
		<section className="flex flex-col pb-6">
			{inPane ? null : <PageHeader title="Settings" />}
			<TabRow label="Settings tabs" items={tabs} value={tab} onChange={go} className="px-2" />
			{Embedded ? <Embedded embedded /> : <GeneralTab />}
		</section>
	);
}

function GeneralTab(): ReactNode {
	const { systems, hidden } = useSystems();
	const sections = settingsSections(systems, hidden);
	const asked = useHashQuery().get("section");
	const picked = sections.find((s) => s.key === asked);
	const shown = picked ?? sections[0];
	const View = shown?.view;
	return (
		<div className="flex flex-col md:flex-row">
				<nav aria-label="Settings sections" className={`${picked ? "hidden md:flex" : "flex"} flex-col gap-1 p-2 md:w-56 md:shrink-0`}>
					{sections.map((s) => (
						<a key={s.key} href={hashRoute("/settings", { section: s.key })} aria-current={s === shown ? "page" : undefined} className="flex min-h-11 items-center rounded-md px-3 text-sm hover:bg-neutral-500/10 aria-[current=page]:bg-neutral-500/15 aria-[current=page]:font-medium">
							{s.title}
						</a>
					))}
				</nav>
				<div className={`${picked ? "block" : "hidden md:block"} min-w-0 flex-1`}>
					{picked ? (
						<a href="#/settings" className="flex min-h-11 items-center gap-1 px-4 text-sm md:hidden">
							<ChevronLeft className="size-4" />
							Settings
						</a>
					) : null}
					{View ? <View /> : <StateBlock kind="empty" text="No settings sections." />}
				</div>
		</div>
	);
}
