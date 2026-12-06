"use client";
// The Knowledge page's dock: maps the #/kb hash (`?tab`, `?wolf`, `?feature`) onto the shared PanelHost. The page collects the views through usePanelViews.
import type { ReactNode } from "react";
import { Filter, MessageSquare } from "lucide-react";
import type { PanelView } from "../../../shared/manifest";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import { PanelHost } from "../../../shared/panel-host";
import { KB_PATH, panelHref, scopeFromQuery } from "../../../shared/panel-scope";
import { nodeAction } from "../model/panel-selection";

export function KnowledgeDock({ views, open, onClose, focusNode, onFocusNode, layout, threads = [] }: { layout?: "side" | "bottom"; views: readonly PanelView[]; open: boolean; onClose: () => void; focusNode: string | null; onFocusNode: (id: string) => void; threads?: readonly { id: string; wolf: string }[] }): ReactNode {
	const query = useHashQuery();
	const scope = scopeFromQuery(query);
	const found = nodeAction(focusNode, threads);
	const cls = "inline-flex min-h-11 items-center gap-1.5 rounded-md border border-transparent bg-foreground/10 px-3 text-sm outline-none focus-visible:border-ring";
	const showOnly = found?.kind === "wolf" && scope.wolf !== found.wolf ? found : null;
	const extra = found ? (
		<>
			<a href={found.href} className={cls}>
				<MessageSquare className="size-4" aria-hidden />
				Open thread
			</a>
			{showOnly ? (
				<button type="button" className={cls} onClick={() => goTo(panelHref(KB_PATH, query, { scope: { wolf: showOnly.wolf } }))}>
					<Filter className="size-4" aria-hidden />
					{`Show ${showOnly.wolf} only`}
				</button>
			) : null}
		</>
	) : null;
	return <PanelHost title="Knowledge" views={views} open={open} onClose={onClose} layout={layout} tab={query.get("tab") ?? undefined} onTabChange={(id) => goTo(panelHref(KB_PATH, query, { tab: id }))} scope={scope} onScopeChange={(s) => goTo(panelHref(KB_PATH, query, { scope: s }))} focusNode={focusNode} onFocusNode={onFocusNode} extra={extra} />;
}
