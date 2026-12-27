"use client";
// The graph page's viewer: every open pane side by side on the right, each with its own back stack. The pane itself is Thread's "viewer.pane" slot view.
import { useContext, useMemo, type ComponentType, type ReactNode } from "react";
import { RuntimeContext } from "../../../shared/app/app";
import type { SlotProps } from "../../../shared/manifest";
import { useSlotViews } from "../../../shared/slots";
import { useIsWide } from "../../../shared/ui/use-media";
import { viewKey } from "../../../shared/viewer/view-descriptor";
import { hostStoreArgs } from "../../../shared/viewer/viewer-host";
import { readerKindsOf } from "../../../shared/viewer/viewer-readers";
import { useViewer } from "../../../shared/viewer/viewer-store";
import { graphViewerHost } from "../model/open-graph-item";

const [WOLF, ID] = hostStoreArgs(graphViewerHost);
type Readers = SlotProps["viewer.pane"]["readers"];
const NO_PREFS = { read: async () => ({ value: null }) };

export function GraphViewerPanes(): ReactNode {
  const rt = useContext(RuntimeContext);
  const prefs = rt?.client?.prefs ?? NO_PREFS;
  const readerViews = useSlotViews(prefs, "viewer.reader");
  const Pane = useSlotViews(prefs, "viewer.pane")[0];
  const readers = useMemo(() => {
    const m: Record<string, Readers[string]> = {};
    for (const R of readerViews) for (const k of readerKindsOf(R)) m[k] = R as Readers[string];
    return m as Readers;
  }, [readerViews]);
  const wide = useIsWide();
  const v = useViewer(WOLF, ID);
  const count = v.panes?.length ?? (v.stack.length > 0 ? 1 : 0);
  if (!Pane || !v.open || count === 0) return null;
  const P: ComponentType<SlotProps["viewer.pane"]> = Pane;
  return (
    <div data-testid="graph-viewer" className="flex min-h-0 w-[min(60%,60rem)] min-w-0 shrink overflow-x-auto max-md:contents">
      {/* Below md every pane is a full-screen sheet, so only the active one is drawn; the others stay in the store for desktop. */}
      {Array.from({ length: count }, (_, i) => i)
        .filter((i) => wide || i === (v.active ?? 0))
        .map((i) => (
          <P
            key={(v.panes ?? [v.stack])[i]?.[0] ? viewKey((v.panes ?? [v.stack])[i]![0]!) : `pane-${i}`}
            wolf={WOLF}
            threadId={ID}
            readers={readers}
            pane={i}
          />
        ))}
    </div>
  );
}
