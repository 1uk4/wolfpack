"use client";
// TH-01.11: the right column of the thread page. It hosts every view the enabled systems put in the "thread.aside" slot (Memory's Status panel,
// later the viewer), one at a time, behind a "Side panels" switcher. The choice is remembered per thread; a choice that is gone falls back to the first.
import { Eye, PanelRight } from "lucide-react";
import { useContext, useEffect, useMemo, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { PanelHost as SharedPanelHost, useLocalPanelState } from "../../../shared/panel-host";
import { usePanelViews } from "../../../shared/panels";
import { useIsWide } from "../../../shared/ui/use-media";
import { readerKindsOf } from "../model/viewer-readers";
import { registerCover } from "../../../shared/chat-bar/pane-area";
import { RuntimeContext } from "../../../shared/app/app";
import { useSlotViews } from "../../../shared/slots";
import { isPanelOpen, isPhonePanelOpen, setPanelOpen, setPhonePanelOpen, subscribePanelOpen, subscribePhonePanelOpen } from "../model/panel-host";
import { registerPanelProvider } from "../model/panel-host";
import { openView, useViewer } from "../model/viewer-store";
import type { ThreadMount, ThreadPageCtx } from "./extension-points";
import { useViz } from "./useViz";
import { useViewerUrl } from "./useViewerUrl";
import { ViewerPanel, type ReaderProps } from "./ViewerPanel";

/** The viz toggle of the viewer header (TH-01.36): hidden for frames. */
function VizToggle({ on, set }: { on: boolean; set: (v: boolean) => void }): ReactNode {
	return (
		<button type="button" aria-label={on ? "Leave visualization mode" : "Visualization mode"} aria-pressed={on} data-testid="viz-toggle" onClick={() => set(!on)} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-muted">
			<Eye className="size-4" aria-hidden />
		</button>
	);
}

/** Without an app runtime (a bare render) there are no panels. */
export const PanelHost: ThreadMount = ({ ctx }) => (useContext(RuntimeContext)?.client?.prefs ? <PanelHostInner ctx={ctx} /> : null);

const PanelHostInner: ThreadMount = ({ ctx }) => {
	const rt = useContext(RuntimeContext)!;
	const views = useSlotViews(rt.client.prefs, "thread.aside");
	const readerViews = useSlotViews(rt.client.prefs, "viewer.reader");
	const readers = useMemo(() => {
		const m: Record<string, ComponentType<ReaderProps>> = {};
		for (const R of readerViews) for (const k of readerKindsOf(R)) m[k] = R as ComponentType<ReaderProps>;
		return m;
	}, [readerViews]);
	const threadId = ctx.id;
	const wolf = ctx.snapshot.thread?.wolf ?? "";
	const { viz, choice, setChoice } = useViz(wolf, threadId, true);
	useViewerUrl(wolf, threadId);
	const [coverEl, setCoverEl] = useState<HTMLElement | null>(null);
	// Outside viz mode the bar centres left of the viewer column; in viz mode the viewer IS the content area (TH-14.41).
	useEffect(() => { registerCover(coverEl && !viz ? coverEl : null); return () => registerCover(null); }, [coverEl, viz]);
	useEffect(() => registerPanelProvider({
		available: (id) => id === "viewer" && wolf !== "",
		open: (_id, props) => { const d = props as { kind?: unknown; id?: unknown; title?: unknown }; if (typeof d?.kind === "string" && typeof d.id === "string") openView(wolf, threadId, { kind: d.kind, id: d.id, ...(typeof d.title === "string" ? { title: d.title } : {}) }); },
	}), [wolf, threadId]);
	const vw = useViewer(wolf, threadId);
	const topView = vw.open ? vw.stack[vw.stack.length - 1] : undefined;
	// One right column at a time: a shown viewer replaces the panel; closing it brings the panel back.
	if (topView) return <ViewerPanel wolf={wolf} threadId={threadId} readers={readers} fill={viz} panelRef={setCoverEl} headerExtra={topView.kind === "frame" ? null : <VizToggle on={choice} set={setChoice} />} />;
	if (!ctx.loaded || wolf === "") return null;
	return <ThreadPanel ctx={ctx} wolf={wolf} thread={views} />;
};

/** Open state: desktop is open by default and remembered; a phone starts closed and opens the Sheet from the header button. */
function usePanelOpen(): [boolean, (open: boolean) => void] {
	const wide = useIsWide();
	const desktop = useSyncExternalStore(subscribePanelOpen, isPanelOpen, () => true);
	const phone = useSyncExternalStore(subscribePhonePanelOpen, isPhonePanelOpen, () => false);
	return wide ? [desktop, setPanelOpen] : [phone, setPhonePanelOpen];
}

/** The 44px header button that opens (or closes) the panel. */
export const PanelToggle: ThreadMount = ({ ctx }) => {
	const [open, setOpen] = usePanelOpen();
	if (!ctx.loaded) return null;
	return (
		<button type="button" aria-label={open ? "Close panel" : "Open panel"} aria-pressed={open} onClick={() => setOpen(!open)} className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-muted">
			<PanelRight className="size-5" aria-hidden />
		</button>
	);
};

/** The shared Activity / Memory / Knowledge panel scoped to this thread. The thread-only details (context size, Compact, the bound task and its Decisions, pool, den) stay in a collapsible "This thread" block above the tab content: the old Status body, embedded. */
function ThreadPanel({ ctx, wolf, thread }: { ctx: ThreadPageCtx; wolf: string; thread: readonly ComponentType<{ wolf: string; threadId: string; embedded?: boolean }>[] }): ReactNode {
	const rt = useContext(RuntimeContext)!;
	const views = usePanelViews(rt.client.prefs, "knowledge");
	const feature = ctx.snapshot.thread?.kind === "feature" ? ctx.id.split("/")[1] : undefined;
	const p = useLocalPanelState({ wolf, ...(feature ? { feature } : {}) });
	const [open, setOpen] = usePanelOpen();
	const details = thread.length === 0 ? undefined : (
		<details data-testid="this-thread" className="w-full rounded-md border border-border">
			<summary className="flex min-h-11 cursor-pointer items-center px-3 text-sm font-medium">This thread</summary>
			<div className="flex flex-col gap-3 px-3 pb-3">{thread.map((V, i) => <V key={i} wolf={wolf} threadId={ctx.id} embedded />)}</div>
		</details>
	);
	return <SharedPanelHost title="Thread panel" views={views} open={open} onClose={() => setOpen(false)} {...p} tab={p.tab ?? "activity"} scopeOptions={{ wolf, ...(feature ? { feature } : {}) }} knowledgeLink extra={details} />;
}
