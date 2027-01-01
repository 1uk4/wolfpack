"use client";
// TH-01.11: the right column of the thread page. It hosts the shared Activity / Memory / Knowledge panel, or the viewer when one is open.
import { Eye, PanelRight } from "lucide-react";
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { FolderGit2 } from "lucide-react";
import { setWorkspacePanel, subscribeWorkspacePanel, workspacePanelOpenFor } from "../model/workspace-panel";
import { PanelHost as SharedPanelHost, useLocalPanelState } from "../../../shared/panel-host";
import { usePanelViews } from "../../../shared/panels";
import { useIsWide } from "../../../shared/ui/use-media";
import { readerKindsOf } from "../../../shared/viewer/viewer-readers";
import { registerCover } from "../../../shared/chat-bar/pane-area";
import { RuntimeContext } from "../../../shared/app/app";
import { useSlotViews } from "../../../shared/slots";
import { isPanelOpen, isPhonePanelOpen, setPanelOpen, setPhonePanelOpen, subscribePanelOpen, subscribePhonePanelOpen } from "../model/panel-host";
import { registerPanelProvider } from "../model/panel-host";
import { openView, useViewer } from "../../../shared/viewer/viewer-store";
import type { ThreadMount, ThreadPageCtx } from "./extension-points";
import { useViz } from "./use-viz";
import { useViewerUrl } from "./use-viewer-url";
import { objectBlocks } from "../model/pins";
import { ViewerPanel, type ReaderProps } from "./viewer-panel";

/** The viz toggle of the viewer header (TH-01.36): hidden for frames. */
function VizToggle({ on, set }: { on: boolean; set: (v: boolean) => void }): ReactNode {
  return (
    <button
      type="button"
      aria-label={on ? "Leave visualization mode" : "Visualization mode"}
      aria-pressed={on}
      data-testid="viz-toggle"
      onClick={() => set(!on)}
      className="inline-flex min-h-11 min-w-11 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-muted"
    >
      <Eye className="size-4" aria-hidden />
    </button>
  );
}

/** Without an app runtime (a bare render) there are no panels. */
export const PanelHost: ThreadMount = ({ ctx }) => (useContext(RuntimeContext)?.client?.prefs ? <PanelHostInner ctx={ctx} /> : null);

const PanelHostInner: ThreadMount = ({ ctx }) => {
  const rt = useContext(RuntimeContext)!;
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
  useEffect(() => {
    registerCover(coverEl && !viz ? coverEl : null);
    return () => registerCover(null);
  }, [coverEl, viz]);
  useEffect(
    () =>
      registerPanelProvider({
        available: (id) => id === "viewer" && wolf !== "",
        open: (_id, props) => {
          const d = props as { kind?: unknown; id?: unknown; title?: unknown; rev?: unknown };
          if (typeof d?.kind === "string" && typeof d.id === "string")
            openView(wolf, threadId, {
              kind: d.kind,
              id: d.id,
              ...(typeof d.title === "string" ? { title: d.title } : {}),
              ...(typeof d.rev === "number" ? { rev: d.rev } : {}),
              ...(d.kind === "frame" ? { wolf } : {}),
            });
        },
      }),
    [wolf, threadId],
  );
  const wsOpen = useSyncExternalStore(subscribeWorkspacePanel, workspacePanelOpenFor, () => null) === threadId;
  const WorkspaceView = useSlotViews(rt.client.prefs, "thread.workspace")[0];
  const readFrame = useMemo(() => (ctx.api?.readFrame ? (path: string) => ctx.api!.readFrame!(wolf, path) : undefined), [ctx.api, wolf]);
  const objects = useMemo(() => objectBlocks(ctx.snapshot.messages ?? []), [ctx.snapshot.messages]);
  const vw = useViewer(wolf, threadId);
  const topView = vw.open ? vw.stack[vw.stack.length - 1] : undefined;
  // One right column at a time: a shown viewer replaces the panel; closing it brings the panel back.
  if (topView)
    return (
      <ViewerPanel
        wolf={wolf}
        threadId={threadId}
        readers={readers}
        objects={objects}
        {...(readFrame ? { readFrame } : {})}
        fill={viz}
        panelRef={setCoverEl}
        headerExtra={topView.kind === "frame" ? null : <VizToggle on={choice} set={setChoice} />}
      />
    );
  if (!ctx.loaded || wolf === "") return null;
  if (wsOpen && WorkspaceView) return <WorkspaceView wolf={wolf} threadId={threadId} onClose={() => setWorkspacePanel(null)} />;
  return <ThreadPanel ctx={ctx} wolf={wolf} />;
};

/** Below this pane width (px) the panel is a sheet over the chat, not a docked column. */
const PANEL_DOCK_MIN = 900;

/** The panel in one pane. `narrow` is null until the pane is measured; `open` is the narrow pane's own, unremembered choice. */
interface PanePanel {
  narrow: boolean | null;
  open: boolean;
  setOpen: (open: boolean) => void;
}
const PanePanelContext = createContext<PanePanel | null>(null);
export const PanePanelProvider = PanePanelContext.Provider;

/** Measures the pane around the element given to the returned ref (the pane's width, not the viewport's), before the first paint. */
export function usePanePanel(threadId: string): [PanePanel, (el: HTMLElement | null) => void] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [narrow, setNarrow] = useState<boolean | null>(null);
  const [openFor, setOpenFor] = useState<string | null>(null);
  useLayoutEffect(() => {
    const pane = el?.closest<HTMLElement>("[data-pane]") ?? el;
    if (!pane) return;
    // A hidden pane has no width: keep the last answer until it has one.
    const apply = (width: number | undefined) => {
      if (!width) return;
      setNarrow(width < PANEL_DOCK_MIN);
      if (width >= PANEL_DOCK_MIN) setOpenFor(null);
    };
    apply(pane.getBoundingClientRect?.().width);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((e) => apply(e[0]?.contentRect.width));
    ro.observe(pane);
    return () => ro.disconnect();
  }, [el]);
  const open = openFor === threadId;
  // One object while nothing changes: a new context value makes React search the whole thread page, transcript included, for its readers.
  const panel = useMemo(() => ({ narrow, open, setOpen: (next: boolean) => setOpenFor(next ? threadId : null) }), [narrow, open, threadId]);
  return [panel, setEl];
}

/** Open state: a docked panel is open by default and remembered; in a narrow pane and on a phone it starts closed and opens from the header button. */
export function usePanelOpen(own?: PanePanel): [boolean, (open: boolean) => void] {
  const wide = useIsWide();
  const inherited = useContext(PanePanelContext);
  const pane = own ?? inherited;
  const desktop = useSyncExternalStore(subscribePanelOpen, isPanelOpen, () => true);
  const phone = useSyncExternalStore(subscribePhonePanelOpen, isPhonePanelOpen, () => false);
  if (!wide) return [phone, setPhonePanelOpen];
  return pane?.narrow ? [pane.open, pane.setOpen] : [desktop, setPanelOpen];
}

/** The 44px header button that opens (or closes) the panel. */
export const PanelToggle: ThreadMount = ({ ctx }) => {
  const [open, setOpen] = usePanelOpen();
  if (!ctx.loaded) return null;
  return (
    <button
      type="button"
      aria-label={open ? "Close panel" : "Open panel"}
      aria-pressed={open}
      onClick={() => setOpen(!open)}
      className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-muted"
    >
      <PanelRight className="size-5" aria-hidden />
    </button>
  );
};

/** The shared Activity / Memory / Knowledge panel scoped to this thread: the tabs and the tab content, nothing above them. */
function ThreadPanel({ ctx, wolf }: { ctx: ThreadPageCtx; wolf: string }): ReactNode {
  const rt = useContext(RuntimeContext)!;
  const views = usePanelViews(rt.client.prefs, "knowledge");
  const feature = ctx.snapshot.thread?.kind === "feature" ? ctx.id.split("/")[1] : undefined;
  const p = useLocalPanelState({ wolf, ...(feature ? { feature } : {}) });
  const [open, setOpen] = usePanelOpen();
  const pane = useContext(PanePanelContext);
  // Nothing until the pane is measured: a docked column or a sheet drawn too early would flash and take focus.
  if (pane && pane.narrow === null) return null;
  return (
    <SharedPanelHost
      title="Thread panel"
      views={views}
      open={open}
      onClose={() => setOpen(false)}
      {...p}
      tab={p.tab ?? "activity"}
      knowledgeLink
      overlay={pane?.narrow === true}
    />
  );
}

const NO_PREFS = { read: async () => ({ value: null }) };
/** The 44px header button for the Workspace panel: a docked column on desktop, a full-screen route on a phone. Hidden when the Workspaces system is off. */
export const WorkspaceToggle: ThreadMount = ({ ctx }) => {
  const rt = useContext(RuntimeContext);
  const wide = useIsWide();
  const views = useSlotViews(rt?.client?.prefs ?? NO_PREFS, "thread.workspace");
  const open = useSyncExternalStore(subscribeWorkspacePanel, workspacePanelOpenFor, () => null) === ctx.id;
  const wolf = ctx.snapshot.thread?.wolf ?? "";
  if (!ctx.loaded || !wolf || views.length === 0) return null;
  const toggle = () => {
    if (wide) setWorkspacePanel(open ? null : ctx.id);
    else window.location.hash = `#/workspace-changes?wolf=${encodeURIComponent(wolf)}&thread=${encodeURIComponent(ctx.id)}`;
  };
  return (
    <button
      type="button"
      aria-label={open ? "Close workspace panel" : "Open workspace panel"}
      aria-pressed={open}
      onClick={toggle}
      className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-muted"
    >
      <FolderGit2 className="size-5" aria-hidden />
    </button>
  );
};
