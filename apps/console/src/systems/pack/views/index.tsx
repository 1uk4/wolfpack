"use client";
import type { ReactNode } from "react";
import { hashRoute } from "../../../shared/manifest";
import { useHashQuery } from "../../../shared/shell/route-seam";
import { PageHeader, Tabs } from "../../../shared/ui/page";
import { useHasPaneHeader, usePaneHeader } from "../../../shared/panes/pane-header";
import { useHealth } from "../hooks";
import { healthSummary, SECTIONS, sectionOf } from "../model";
import { WolfPage } from "./wolves";
import { DomainsSection, ThisDeviceSection, HealthSection, MachinesSection, WolvesSection } from "./sections";
import { DevicesSection } from "./devices";
import { KeysSection } from "./keys";

/** The Pack page: `#/pack?section=machines|wolves|devices|keys|health` (`&machine=<id>` picks the machine on Keys). Each section loads its own data and shows its own "as of" line. */
export function PackPage({ embedded = false, section: forced }: { embedded?: boolean; section?: string } = {}): ReactNode {
	const query = useHashQuery();
	const section = forced ? sectionOf(new URLSearchParams({ section: forced })) : sectionOf(query);
	const health = useHealth().data;
	// In a pane the header already says "Pack"; the health line rides in its status slot, and the view draws no title of its own.
	const inPane = useHasPaneHeader() || embedded;
	usePaneHeader({ status: health ? <span className="text-xs text-muted-foreground">{healthSummary(health)}</span> : undefined });
	const tabs: { id: string; label: string; href: string }[] = SECTIONS.map((s) => ({ id: s.id, label: s.label, href: hashRoute("/pack", { section: s.id }) }));
	tabs.push({ id: "updates", label: "Updates", href: "#/pack/updates" });
	const body = (): ReactNode => {
		if (section === "wolves" && query.get("wolf")) return <WolfPage name={query.get("wolf")!} />;
		if (section === "wolves") return <WolvesSection />;
		if (section === "devices") return <DevicesSection />;
		if (section === "keys") return <KeysSection />;
		if (section === "domains") return <DomainsSection />;
		if (section === "this-device") return <ThisDeviceSection />;
		if (section === "health") return <HealthSection />;
		return <MachinesSection />;
	};
	return (
		<section className="flex flex-col pb-6">
			{inPane ? null : <PageHeader title="Pack" />}
			{forced ? null : <Tabs label="Pack sections" items={tabs} current={section} />}
			{body()}
		</section>
	);
}

/** The Settings Workspace tab: Pack's domains section on its own. */
export const WorkspaceTab = (): ReactNode => <PackPage embedded section="domains" />;
