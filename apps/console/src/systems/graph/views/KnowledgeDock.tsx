"use client";
// The docked panel of the Knowledge page: the Tabs of the views the enabled knowledge, memory and activity systems contribute (`?tab=`, default the first).
// It receives the views as a prop: the page collects them through usePanelViews and never imports a contributing system.
import type { ReactNode } from "react";
import type { PanelView } from "../../../shared/manifest";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import { SidePanel } from "../../../shared/ui/side-panel";
import { KB_PATH } from "../model/panel-selection";
import { panelHref, scopeFromQuery } from "../../../shared/panel-scope";
import { ScopeChip } from "../../../shared/ui/scope-chip";
import { useWolfNames } from "../../../shared/wolf-names";
import { Tabs } from "../../../shared/ui/tabs";

export function KnowledgeDock({ views, open, onClose, focusNode, onFocusNode, layout }: { layout?: "side" | "bottom"; views: readonly PanelView[]; open: boolean; onClose: () => void; focusNode: string | null; onFocusNode: (id: string) => void }): ReactNode {
	const query = useHashQuery();
	const wolves = useWolfNames().data ?? [];
	if (views.length === 0) return null;
	const scope = scopeFromQuery(query);
	const active = views.find((v) => v.id === query.get("tab")) ?? views[0]!;
	const choose = (id: string): void => goTo(panelHref(KB_PATH, query, { tab: id }));
	const View = active.view;
	return (
		<SidePanel open={open} onClose={onClose} title="Knowledge" layout={layout} header={<Tabs label="Knowledge panel" variant="segmented" value={active.id} onChange={choose} items={views.map((v) => ({ id: v.id, label: v.label }))} />}>
			<div className="mb-3"><ScopeChip scope={scope} wolves={wolves} onChange={(next) => goTo(panelHref(KB_PATH, query, { scope: next }))} /></div>
			<View scope={scope} focusNode={focusNode ?? undefined} onFocusNode={onFocusNode} />
		</SidePanel>
	);
}
