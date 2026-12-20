"use client";
// The graph page's viewer: every open pane side by side on the right, each with its own back stack (shared with the thread page's ViewerPanel).
import { viewKey } from "../../thread/model/view-descriptor";
import { useContext, useMemo, type ComponentType, type ReactNode } from "react";
import { useIsWide } from "../../../shared/ui/use-media";
import { RuntimeContext } from "../../../shared/app/app";
import { useSlotViews } from "../../../shared/slots";
import { hostStoreArgs } from "../../thread/model/viewer-host";
import { readerKindsOf } from "../../thread/model/viewer-readers";
import { useViewer } from "../../thread/model/viewer-store";
import { ViewerPanel, type ReaderProps } from "../../thread/views/ViewerPanel";
import { graphViewerHost } from "../model/open-graph-item";

const [WOLF, ID] = hostStoreArgs(graphViewerHost);

export function GraphViewerPanes(): ReactNode {
	const rt = useContext(RuntimeContext);
	const views = useSlotViews(rt?.client?.prefs ?? { read: async () => ({ value: null }) }, "viewer.reader");
	const readers = useMemo(() => {
		const m: Record<string, ComponentType<ReaderProps>> = {};
		for (const R of views) for (const k of readerKindsOf(R)) m[k] = R as ComponentType<ReaderProps>;
		return m;
	}, [views]);
	const wide = useIsWide();
	const v = useViewer(WOLF, ID);
	const count = v.panes?.length ?? (v.stack.length > 0 ? 1 : 0);
	if (!v.open || count === 0) return null;
	return (
		<div data-testid="graph-viewer" className="flex min-h-0 w-[min(60%,60rem)] min-w-0 shrink overflow-x-auto max-md:contents">
			{/* Below md every pane is a full-screen sheet, so only the active one is drawn; the others stay in the store for desktop. */}
			{Array.from({ length: count }, (_, i) => i).filter((i) => wide || i === (v.active ?? 0)).map((i) => <ViewerPanel key={(v.panes ?? [v.stack])[i]?.[0] ? viewKey((v.panes ?? [v.stack])[i]![0]!) : `pane-${i}`} wolf={WOLF} threadId={ID} readers={readers} pane={i} />)}
		</div>
	);
}
