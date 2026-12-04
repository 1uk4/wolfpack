"use client";
import type { ReactNode } from "react";
import { hashRoute } from "../../../shared/manifest";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import { PageHeader, Tabs } from "../../../shared/ui/page";
import { SECTIONS, sectionOf } from "../model";
import { DevicesSection, HealthSection, KeysSection, MachinesSection, WolvesSection } from "./sections";

/** The Pack page: `#/pack?section=machines|wolves|devices|keys|health` (`&machine=<id>` picks the machine on Keys). Each section loads its own data and shows its own "as of" line. */
export function PackPage(): ReactNode {
	const query = useHashQuery();
	const section = sectionOf(query);
	const tabs: { id: string; label: string; href: string }[] = SECTIONS.map((s) => ({ id: s.id, label: s.label, href: hashRoute("/pack", { section: s.id }) }));
	tabs.push({ id: "updates", label: "Updates", href: "#/pack/updates" });
	const body = (): ReactNode => {
		if (section === "wolves") return <WolvesSection />;
		if (section === "devices") return <DevicesSection />;
		if (section === "keys") return <KeysSection machine={query.get("machine")} pick={(id) => goTo(hashRoute("/pack", { section: "keys", machine: id }))} />;
		if (section === "health") return <HealthSection />;
		return <MachinesSection />;
	};
	return (
		<section className="flex flex-col pb-6">
			<PageHeader title="Pack" />
			<Tabs label="Pack sections" items={tabs} current={section} />
			{body()}
		</section>
	);
}
