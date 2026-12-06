"use client";
// The shared panel host: the docked Activity / Memory / Knowledge panel any page mounts with a scope. Controlled: the page owns tab and scope.
// The views are the panels of the knowledge nav group (usePanelViews(prefs, "knowledge")); a thread page mounts it with ThreadPanelExample's shape:
//   const p = useLocalPanelState({ wolf, feature });
//   <PanelHost title="Thread panel" views={views} open={open} onClose={close} {...p} scopeOptions={{ wolf, feature }} knowledgeLink />
// Layout: the tab row is the header; the body starts with one row, scope chip left and the view's toolbar (Activity's Filters) right, then the view.
import { BookOpen } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useRuntime } from "./app/app";
import type { PanelView } from "./manifest";
import { KB_PATH, panelHref, type PanelScope } from "./panel-scope";
import { PanelToolbarProvider } from "./panel-toolbar";
import { usePanelViews } from "./panels";
import { SidePanel } from "./ui/side-panel";
import { ScopeChip } from "./ui/scope-chip";
import { Tabs } from "./ui/tabs";
import { useWolfNames } from "./wolf-names";

export interface PanelHostProps {
	views: readonly PanelView[];
	open: boolean;
	onClose: () => void;
	tab: string | undefined;
	onTabChange: (id: string) => void;
	scope: PanelScope;
	onScopeChange: (s: PanelScope) => void;
	/** The narrowest scope the page allows (a thread's {wolf, feature}); "Back to this thread" returns to it from any other scope. */
	scopeOptions?: PanelScope;
	focusNode?: string | null;
	onFocusNode?: (id: string) => void;
	/** Show "Open in Knowledge" (off on the Knowledge page itself). */
	knowledgeLink?: boolean;
	layout?: "side" | "bottom";
	/** Extra controls below the scope row (the graph's node action). */
	extra?: ReactNode;
	/** Names the panel for assistive tech and its tab row. Default "Panel". */
	title?: string;
}

/** Local tab and scope state for a page that keeps them in memory. The tab defaults to the first view. */
export function useLocalPanelState(initialScope: PanelScope = {}): { tab: string | undefined; onTabChange: (id: string) => void; scope: PanelScope; onScopeChange: (s: PanelScope) => void } {
	const [tab, onTabChange] = useState<string | undefined>(undefined);
	const [scope, onScopeChange] = useState<PanelScope>(initialScope);
	return { tab, onTabChange, scope, onScopeChange };
}

/** How a thread page mounts the host (compile-checked): views from the runtime's prefs, state local to the page. */
export function ThreadPanelExample({ wolf, feature, open, onClose }: { wolf: string; feature?: string; open: boolean; onClose: () => void }): ReactNode {
	const views = usePanelViews(useRuntime().client.prefs, "knowledge");
	const p = useLocalPanelState({ wolf, feature });
	return <PanelHost title="Thread panel" views={views} open={open} onClose={onClose} {...p} scopeOptions={{ wolf, feature }} knowledgeLink />;
}

const FOCUS = "outline-none border border-transparent focus-visible:border-ring";

export function PanelHost({ views, open, onClose, tab, onTabChange, scope, onScopeChange, scopeOptions, focusNode, onFocusNode, knowledgeLink, layout, extra, title = "Panel" }: PanelHostProps): ReactNode {
	const wolves = useWolfNames().data ?? [];
	const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
	if (views.length === 0) return null;
	const active = views.find((v) => v.id === tab) ?? views[0]!;
	const View = active.view;
	const away = scopeOptions !== undefined && (scope.wolf !== scopeOptions.wolf || scope.feature !== scopeOptions.feature);
	const header = (
		<div className="flex min-w-0 items-center gap-2">
			<div className="min-w-0 flex-1"><Tabs label={`${title} tabs`} variant="segmented" value={active.id} onChange={onTabChange} items={views.map((v) => ({ id: v.id, label: v.label }))} /></div>
			{knowledgeLink ? (
				<a href={panelHref(KB_PATH, new URLSearchParams(), { tab: active.id, scope })} aria-label="Open in Knowledge" title="Open in Knowledge" className={`inline-flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-foreground/10 ${FOCUS}`}><BookOpen className="size-4" aria-hidden /></a>
			) : null}
		</div>
	);
	return (
		<SidePanel open={open} onClose={onClose} title={title} layout={layout} header={header}>
			<div className="mb-3 flex min-w-0 items-start gap-2">
				<div className="min-w-0 flex-1"><ScopeChip scope={scope} wolves={wolves} onChange={onScopeChange} /></div>
				<div ref={setToolbar} className="flex shrink-0 items-center" />
			</div>
			{away || extra ? (
				<div className="mb-3 flex flex-wrap items-center gap-2">
					{away ? <button type="button" className={`min-h-11 rounded-md px-3 text-sm hover:bg-foreground/10 ${FOCUS}`} onClick={() => onScopeChange(scopeOptions)}>Back to this thread</button> : null}
					{extra}
				</div>
			) : null}
			<PanelToolbarProvider value={toolbar}><View scope={scope} focusNode={focusNode ?? undefined} onFocusNode={onFocusNode} /></PanelToolbarProvider>
		</SidePanel>
	);
}
