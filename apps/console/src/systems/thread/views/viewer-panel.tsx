"use client";
// TH-22: the thread's viewer panel. A 480px column on md+ (resizable, width stored globally), a full-screen sheet below md (its header clears the status-bar inset so Close stays reachable). The stack, its
// persistence and the header controls are the old viewer's; the bodies come from `readers` (Work and Knowledge register them through the
// "viewer.reader" slot, so Thread never imports them). Frames are read through `readFrame` (the hub) and drawn by FrameReader.
import { ArrowLeft, Maximize2, Minimize2, Pin, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { FrameReader } from "./frame-reader";
import { objectCards } from "./cards/object-registry";
import type { ObjectBlock } from "../model/pins";
import { pinView, unpinView, useThreadPins } from "../model/pin-store";
import { useMacWindowButtons } from "../../../shared/shell/electron-chrome";
import { coverOutside } from "../../../shared/viewer/cover";
import { pushEscLayer } from "../../../shared/ui/dismiss";
import { zClass } from "../../../shared/ui/z-layers";
import { viewKey } from "../../../shared/viewer/view-descriptor";
import { useViewer } from "../../../shared/viewer/viewer-store";
import { clampViewerWidth, DEFAULT_VIEWER_WIDTH, readViewerWidth, writeViewerWidth } from "../model/viewer-width";

export interface ReaderProps {
  kind: string;
  id: string;
  onTitle(title: string): void;
  onOpen(d: { kind: string; id: string }): void;
}
export interface ViewerPanelProps {
  wolf: string;
  threadId: string;
  readers: Readonly<Record<string, ComponentType<ReaderProps>>>;
  /** Viz mode: fill the width instead of the 480px column. */
  fill?: boolean;
  /** Extra header buttons (the viz toggle). */
  headerExtra?: ReactNode;
  /** The panel's root element (null on unmount): the chat bar centres on it in viz mode. */
  panelRef?: (el: HTMLElement | null) => void;
  /** Reads a frame file of this wolf; absent when the source cannot. */
  readFrame?: (path: string) => Promise<Blob>;
  /** This thread's objects (latest revisions): checklist, decision and graph pins are drawn from them with the transcript cards. */
  objects?: readonly ObjectBlock[];
  /** Draw one pane of a multi-pane host (its own stack, back and close) as a flex column instead of the thread's single panel. */
  pane?: number;
}

const typing = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable === true);
};
const btn =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring";

export function ViewerPanel({ wolf, threadId, readers, fill, headerExtra, panelRef, readFrame, objects, pane }: ViewerPanelProps): ReactNode {
  const v = useViewer(wolf, threadId);
  const pinned = useThreadPins(threadId);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const stack = pane === undefined ? v.stack : ((v.panes ?? [v.stack])[pane] ?? []);
  const top = stack[stack.length - 1];
  const shown = v.open && !!top;
  const closeViewer = useCallback(() => (pane === undefined ? v.closeViewer() : v.closePane(pane)), [pane, v]);
  useEffect(() => {
    if (!shown || (pane !== undefined && pane !== (v.active ?? 0))) return; // only the active pane handles Escape
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !typing(e.target)) closeViewer();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shown, closeViewer, pane, v.active]);

  const [desktop, setDesktop] = useState(false);
  const [width, setWidth] = useState(DEFAULT_VIEWER_WIDTH);
  useEffect(() => {
    const mq = typeof window.matchMedia === "function" ? window.matchMedia("(min-width: 768px)") : null;
    const sync = () => setDesktop(!!mq?.matches);
    sync();
    mq?.addEventListener?.("change", sync);
    return () => mq?.removeEventListener?.("change", sync);
  }, []);
  useEffect(() => setWidth(readViewerWidth(window.localStorage)), []);
  // Full screen is layout only (same elements, so a frame never reloads) and lasts while the panel is shown on this page.
  const [full, setFull] = useState(false);
  const canFull = desktop && pane === undefined;
  const isFull = full && canFull && shown;
  const mac = useMacWindowButtons();
  useEffect(() => {
    if (!shown || !canFull) setFull(false);
  }, [shown, canFull]);
  useEffect(() => () => setFull(false), [wolf, threadId]); // also runs when a kept thread page is hidden
  const root = useRef<HTMLElement | null>(null);
  const toggle = useRef<HTMLButtonElement | null>(null);
  const rootRef = useCallback(
    (el: HTMLElement | null) => {
      root.current = el;
      panelRef?.(el);
    },
    [panelRef],
  );
  useLayoutEffect(() => (isFull && root.current ? coverOutside(root.current) : undefined), [isFull]);
  const flip = (next: boolean) => {
    setFull(next);
    toggle.current?.focus({ preventScroll: true });
  };
  // The newest Esc layer wins: a dialog opened over full screen closes first, and the panel's own Esc stays unheard.
  useEffect(() => (isFull ? pushEscLayer(() => flip(false)) : undefined), [isFull]);
  const drag = useRef<{ x: number; w: number } | null>(null);
  const widthRef = useRef(width);
  widthRef.current = width;
  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    writeViewerWidth(window.localStorage, widthRef.current);
  };
  const key = top ? viewKey(top) : "";
  const onTitle = useCallback((t: string) => setTitles((m) => (m[key] === t ? m : { ...m, [key]: t })), [key]);

  if (!shown || !top) return null;
  const Reader = readers[top.kind];
  const obj = objectCards[top.kind] ? objects?.find((b) => b.type === top.kind && b.objectId === top.id) : undefined;
  const objTitle = obj && typeof (obj.data as { title?: unknown }).title === "string" ? (obj.data as { title: string }).title : undefined;
  const title = top.title ?? titles[key] ?? objTitle ?? top.id;
  const isPinned = pinned.some((p) => p.kind === top.kind && p.id === top.id);
  let body: ReactNode;
  if (top.kind === "frame")
    body = readFrame ? (
      <FrameReader key={key} path={top.id} rev={top.rev} read={readFrame} />
    ) : (
      <p data-testid="viewer-frame-unavailable" className="p-4 text-muted-foreground">
        This host cannot show frames.
      </p>
    );
  else if (objectCards[top.kind] && !Reader) {
    const o = obj;
    const Card = objectCards[top.kind]!;
    body = o ? (
      <div className="p-3">
        <Card objectId={o.objectId} rev={o.rev} data={o.data} />
      </div>
    ) : (
      <p data-testid="viewer-object-missing" className="p-4 text-muted-foreground">
        This {top.kind} isn't in this thread any more.
      </p>
    );
  } else if (!Reader) body = <p className="p-4 text-muted-foreground">No viewer for kind {top.kind}</p>;
  else body = <Reader key={key} kind={top.kind} id={top.id} onTitle={onTitle} onOpen={(d) => v.pushView(d, pane)} />;
  const frameClass = isFull
    ? `fixed inset-0 ${zClass.modal} pb-safe`
    : `relative ${fill || pane !== undefined ? "min-w-0 flex-1" : "shrink-0"} border-l border-border max-md:fixed max-md:inset-0 max-md:z-40 max-md:pb-safe max-md:w-full max-md:border-l-0`;
  const FullIcon = isFull ? Minimize2 : Maximize2;
  const fullLabel = isFull ? "Back to two panes" : "Full screen";
  return (
    <>
      {/* Holds the docked column's width while the panel covers the window, so the chat keeps its layout and scroll position. */}
      {isFull && !fill && <div aria-hidden data-testid="viewer-placeholder" className="shrink-0" style={{ width }} />}
      <aside
        ref={rootRef}
        data-testid="viewer-panel"
        data-kind={top.kind}
        data-full={isFull || undefined}
        {...(isFull ? { role: "dialog", "aria-modal": true, "aria-label": title } : {})}
        onPointerDownCapture={pane === undefined ? undefined : () => v.setActivePane(pane)}
        className={`flex flex-col bg-background text-sm text-foreground ${frameClass}`}
        style={desktop && !fill && pane === undefined && !isFull ? { width } : undefined}
      >
        {desktop && !fill && pane === undefined && !isFull && (
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- pointer-drag resize handle; the keyboard route is the viewer's own width setting
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize viewer"
            data-testid="viewer-resize"
            className="absolute inset-y-0 -left-[3px] z-10 w-[6px] cursor-col-resize touch-none hover:bg-border active:bg-border"
            onPointerDown={(e) => {
              drag.current = { x: e.clientX, w: width };
              e.currentTarget.setPointerCapture?.(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (drag.current) setWidth(clampViewerWidth(drag.current.w + drag.current.x - e.clientX, window.innerWidth));
            }}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onDoubleClick={() => {
              setWidth(DEFAULT_VIEWER_WIDTH);
              writeViewerWidth(window.localStorage, DEFAULT_VIEWER_WIDTH);
            }}
          />
        )}
        <div
          className={`flex min-h-11 shrink-0 items-center gap-1 border-b border-border pt-safe pl-[max(0.25rem,var(--safe-left))] pr-[max(0.25rem,var(--safe-right))]${isFull && mac ? " wp-drag wp-lights-gutter" : ""}`}
          data-testid="viewer-header"
        >
          {stack.length > 1 && (
            <button type="button" aria-label="Back" data-testid="viewer-back" onClick={() => v.backView(pane)} className={btn}>
              <ArrowLeft className="size-4" aria-hidden />
            </button>
          )}
          <span className="min-w-0 flex-1 truncate px-1 font-medium" data-testid="viewer-title">
            {title}
          </span>
          {headerExtra}
          {canFull && (
            <button type="button" aria-label={fullLabel} title={fullLabel} data-testid="viewer-full" ref={toggle} onClick={() => flip(!isFull)} className={btn}>
              <FullIcon className="size-4" aria-hidden />
            </button>
          )}
          <button
            type="button"
            aria-label={isPinned ? "Unpin view" : "Pin view"}
            aria-pressed={isPinned}
            data-testid="viewer-pin"
            onClick={() => (isPinned ? unpinView(threadId, top) : pinView(threadId, { kind: top.kind, id: top.id, title }))}
            className={btn}
          >
            <Pin className={`size-4 ${isPinned ? "fill-current" : ""}`} aria-hidden />
          </button>
          <button type="button" aria-label="Close viewer" data-testid="viewer-close" onClick={closeViewer} className={btn}>
            <X className="size-4" aria-hidden />
          </button>
        </div>
        <div
          className="min-h-0 flex-1 overflow-y-auto"
          data-testid="viewer-body"
          style={fill && !isFull && top.kind !== "frame" ? { paddingBottom: "calc(var(--chat-bar-h, 0px) + 1rem)" } : undefined}
        >
          {body}
        </div>
      </aside>
    </>
  );
}
