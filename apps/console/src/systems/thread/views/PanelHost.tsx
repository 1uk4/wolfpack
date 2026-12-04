"use client";
// TH-01.11: the right column of the thread page. It hosts every view the enabled systems put in the "thread.aside" slot (Memory's Status panel,
// later the viewer), one at a time, behind a "Side panels" switcher. The choice is remembered per thread; a choice that is gone falls back to the first.
import { ChevronsLeft, ChevronsRight } from "lucide-react";
import { useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { RuntimeContext } from "../../../shared/app/app";
import { useSlotViews } from "../../../shared/slots";
import { RIGHT_PANEL_KEY, isPanelOpen, parseSelections, resolveSelected, setPanelOpen, subscribePanelOpen, withSelection } from "../model/panel-host";
import type { ThreadMount } from "./extension-points";

const read = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string): void => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

/** A panel's tab label: `panelLabel` on the view, else its display name, else "Status" for a lone panel. */
const labelOf = (v: unknown, i: number, total: number): string => {
	const x = v as { panelLabel?: string; displayName?: string };
	return x.panelLabel ?? x.displayName ?? (total === 1 ? "Status" : `Panel ${i + 1}`);
};

/** Without an app runtime (a bare render) there are no panels. */
export const PanelHost: ThreadMount = ({ ctx }) => (useContext(RuntimeContext)?.client?.prefs ? <PanelHostInner ctx={ctx} /> : null);

const PanelHostInner: ThreadMount = ({ ctx }) => {
	const rt = useContext(RuntimeContext)!;
	const views = useSlotViews(rt.client.prefs, "thread.aside");
	const threadId = ctx.id;
	const wolf = ctx.snapshot.thread?.wolf ?? "";
	const open = useSyncExternalStore(subscribePanelOpen, isPanelOpen, () => true);
	const [chosen, setChosen] = useState<Record<string, string>>({});
	useEffect(() => { setChosen(parseSelections(read(RIGHT_PANEL_KEY))); }, []);
	if (views.length === 0 || !ctx.loaded) return null;
	const ids = views.map((_, i) => `p${i}-${labelOf(views[i], i, views.length)}`);
	const selected = resolveSelected(chosen[threadId], ids);
	const select = (id: string) => {
		const next = withSelection(parseSelections(read(RIGHT_PANEL_KEY)), threadId, id);
		write(RIGHT_PANEL_KEY, JSON.stringify(next));
		setChosen(next);
	};
	const toggle = () => setPanelOpen(!open);
	if (!open) {
		return (
			<aside data-testid="panel-host" data-open="false" className="flex w-9 shrink-0 flex-col items-center border-l border-border py-2">
				<button type="button" aria-label="Open side panel" onClick={toggle} className="inline-flex min-h-11 min-w-11 items-center justify-center"><ChevronsLeft className="size-4" aria-hidden /></button>
			</aside>
		);
	}
	return (
		<aside data-testid="panel-host" data-open="true" data-panel={selected} className="flex w-80 shrink-0 flex-col border-l border-border text-sm max-md:hidden">
			<div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
				<div role="tablist" aria-label="Side panels" className="flex min-w-0 items-center gap-1">
					{views.map((v, i) => (
						<button key={ids[i]} type="button" role="tab" aria-selected={ids[i] === selected} onClick={() => select(ids[i]!)} className={`min-h-11 truncate rounded px-1.5 text-sm ${ids[i] === selected ? "bg-muted font-medium" : "text-muted-foreground hover:bg-muted"}`}>{labelOf(v, i, views.length)}</button>
					))}
				</div>
				<button type="button" aria-label="Collapse side panel" onClick={toggle} className="inline-flex min-h-11 min-w-11 items-center justify-center"><ChevronsRight className="size-4" aria-hidden /></button>
			</div>
			{views.map((V, i) => (
				<div key={ids[i]} hidden={ids[i] !== selected} className={ids[i] === selected ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
					<V wolf={wolf} threadId={threadId} embedded />
				</div>
			))}
		</aside>
	);
};
