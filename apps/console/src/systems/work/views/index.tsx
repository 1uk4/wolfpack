"use client";
import type { ReactNode } from "react";
import { useHashQuery } from "../../../shared/shell/route-seam";
import { PageHeader, Tabs } from "../../../shared/ui/page";
import { workLinks } from "../links";
import { tabOf } from "../model";
import { ApprovalsView } from "./approvals";
import { WorkDetailView } from "./detail";
import { WorkListView } from "./list";

/**
 * The Work page. `#/work` is the list (`&workspace=<id>`), `#/work?tab=approvals` the pending requests, `#/work?id=<full id>` one item.
 * Each part loads its own data and refetches on the `work.items` topic.
 */
export function WorkPage(): ReactNode {
	const query = useHashQuery();
	const id = query.get("id");
	if (id) return <WorkDetailView id={id} />;
	const tab = tabOf(query);
	return (
		<section className="flex min-h-0 flex-1 flex-col">
			<PageHeader title="Work" />
			<Tabs
				label="Work sections"
				items={[{ id: "list", label: "Items", href: workLinks.index() }, { id: "approvals", label: "Approvals", href: workLinks.approvals() }]}
				current={tab}
			/>
			{tab === "approvals" ? <ApprovalsView /> : <WorkListView workspace={query.get("workspace")} />}
		</section>
	);
}
