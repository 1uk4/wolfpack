"use client";
import type { ReactNode } from "react";
import { AsOf } from "../../../shared/app/connection-banner";
import { useHashQuery } from "../../../shared/shell/route-seam";
import { PageHeader, StateBlock, Tabs } from "../../../shared/ui/page";
import { hashRoute } from "../../../shared/manifest";
import { usePackData } from "../api";
import { SECTIONS, sectionOf } from "../model";
import { DevicesSection, HealthSection, KeysSection, MachinesSection, WolvesSection } from "./sections";

/** The Pack page: `#/pack?section=machines|wolves|devices|keys|health` (`&machine=<id>` picks the machine on Keys). */
export function PackPage(): ReactNode {
	const query = useHashQuery();
	const section = sectionOf(query);
	const { load, reload } = usePackData();
	const tabs = SECTIONS.map((s) => ({ id: s.id, label: s.label, href: hashRoute("/pack", { section: s.id }) }));
	const body = (): ReactNode => {
		if (section === "devices") return <DevicesSection />;
		if (load.status === "loading") return <StateBlock kind="loading" text="Loading the pack…" />;
		if (load.status === "error") return <StateBlock kind="error" text={load.message} onRetry={reload} />;
		const d = load.data;
		if (section === "wolves") return <WolvesSection wolves={d.wolves} etag={d.etag} reload={reload} />;
		if (section === "keys") {
			const machine = query.get("machine") ?? d.machines[0]?.id ?? "";
			return <KeysSection machines={d.machines} machine={machine} pick={(id) => { window.location.hash = hashRoute("/pack", { section: "keys", machine: id }); }} />;
		}
		if (section === "health") return <HealthSection health={d.health} />;
		return <MachinesSection machines={d.machines} reload={reload} />;
	};
	return (
		<section className="flex flex-col pb-6">
			<PageHeader title="Pack" note={load.status === "ready" && load.asOf ? <AsOf asOf={load.asOf} /> : undefined} />
			<Tabs label="Pack sections" items={tabs} current={section} />
			{body()}
		</section>
	);
}
