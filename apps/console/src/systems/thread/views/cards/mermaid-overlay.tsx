"use client";
// A diagram opened full-screen inside the thread's session area: drag to pan, wheel or buttons to zoom, Esc to close.
// It sits in the page's own box, so the app chrome stays visible and reachable.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Maximize, Minus, Plus, X } from "lucide-react";
import { pushEscLayer } from "../../../../shared/ui/dismiss";
import { fitGraphView, fitZoomFor, naturalSizeOf, wheelZoomFactor, zoomedGraphView, type Viewport } from "../../model/pan-zoom";
import { useOpenDiagramState } from "./diagram-context";
import { MermaidError } from "./mermaid-error";
import { renderMermaid } from "./mermaid-render";
import type { ThreadMount } from "../extension-points";

const STEP = 1.25;
type Drawn = { svg: string } | { error: string } | null;

const tool =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground md:min-h-8 md:min-w-8";

export function MermaidOverlay({ source, onClose }: { source: string; onClose: () => void }): ReactNode {
  const [drawn, setDrawn] = useState<Drawn>(null);
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<Viewport | null>(null);
  const [dragging, setDragging] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const adjusted = useRef(false);
  const drag = useRef<{ id: number; x: number; y: number; start: Viewport } | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const svg = drawn && "svg" in drawn ? drawn.svg : null;
  const natural = svg ? naturalSizeOf(svg) : { w: 600, h: 400 };

  const size = useCallback(() => ({ w: area.current?.clientWidth ?? 0, h: area.current?.clientHeight ?? 0 }), []);
  const fit = useCallback(() => {
    const vp = size();
    setView(fitGraphView(natural, vp, fitZoomFor(natural, vp)));
  }, [natural.w, natural.h, size]); // oxlint-disable-line react-hooks/exhaustive-deps
  const floor = fitZoomFor(natural, size());

  useEffect(() => {
    let current = true;
    setDrawn(null);
    setView(null);
    adjusted.current = false;
    renderMermaid(source).then(
      (s) => {
        if (current) setDrawn({ svg: s });
      },
      (e: unknown) => {
        if (current) setDrawn({ error: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => {
      current = false;
    };
  }, [source, attempt]);

  useLayoutEffect(() => {
    if (svg) fit();
  }, [svg, fit]);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeBtn.current?.focus();
    const pop = pushEscLayer(() => closeRef.current());
    return () => {
      pop();
      if (opener?.isConnected) opener.focus?.();
    };
  }, []);

  useEffect(() => {
    const el = area.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (!adjusted.current && svg) fit();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [svg, fit]);

  const zoom = useCallback(
    (factor: number, focus?: { x: number; y: number }) => {
      const vp = size();
      setView((v) => (v ? zoomedGraphView(v, factor, fitZoomFor(natural, vp), focus ?? { x: vp.w / 2, y: vp.h / 2 }, natural, vp) : v));
      adjusted.current = true;
    },
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [natural.w, natural.h, size],
  );

  // The wheel listener is native and non-passive so it can stop the page scrolling underneath.
  useEffect(() => {
    const el = area.current;
    if (!el || !svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoom(wheelZoomFactor(e.deltaY, e.deltaMode), { x: e.clientX - r.left, y: e.clientY - r.top });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [svg, zoom]);

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !view || view.zoom <= floor || (e.target as HTMLElement).closest("button")) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, start: view };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDragging(true);
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    adjusted.current = true;
    setView({ zoom: d.start.zoom, x: d.start.x + e.clientX - d.x, y: d.start.y + e.clientY - d.y });
  };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
  };

  const atFloor = !view || view.zoom <= floor;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Diagram focus"
      data-testid="diagram-overlay"
      className="absolute inset-0 z-30 flex min-h-0 flex-col bg-background/80 backdrop-blur-md"
    >
      <div className="flex items-center gap-2 border-b px-4 py-1 text-sm">
        <span className="font-medium">Diagram</span>
        <span className="text-muted-foreground">from this session</span>
        <div className="ml-auto flex items-center gap-1">
          <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => zoom(1 / STEP)} className={tool}>
            <Minus className="size-4" aria-hidden="true" />
          </button>
          <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => zoom(STEP)} className={tool}>
            <Plus className="size-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Fit diagram to view"
            title="Fit diagram to view"
            onClick={() => {
              adjusted.current = false;
              fit();
            }}
            className={tool}
          >
            <Maximize className="size-4" aria-hidden="true" />
          </button>
          <button ref={closeBtn} type="button" aria-label="Close" title="Close (Esc)" onClick={onClose} className={tool}>
            <X className="size-5" aria-hidden="true" />
            <kbd className="ml-1 hidden rounded border px-1 text-[10px] md:inline">Esc</kbd>
          </button>
        </div>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {drawn === null && (
          <p role="status" className="p-4 text-sm text-muted-foreground">
            Rendering diagram…
          </p>
        )}
        {drawn && "error" in drawn && <MermaidError source={source} error={drawn.error} retry={() => setAttempt((n) => n + 1)} className="m-4" />}
        {svg && (
          <div
            ref={area}
            data-testid="diagram-area"
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            className="absolute inset-0 overflow-hidden"
            style={{ touchAction: "none", cursor: dragging ? "grabbing" : atFloor ? "default" : "grab" }}
          >
            <div
              data-testid="diagram-content"
              className="origin-top-left [&>svg]:size-full"
              style={{
                width: natural.w,
                height: natural.h,
                transform: view ? `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` : undefined,
                opacity: view ? 1 : 0,
                transition: dragging || !view ? "none" : "transform 180ms, opacity 160ms",
              }}
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          </div>
        )}
        <p className="pointer-events-none absolute bottom-2 left-0 right-0 text-center text-xs text-muted-foreground">Drag to pan · scroll to zoom</p>
      </div>
    </div>
  );
}

/** The thread page's overlay mount: shows the open diagram, if any. */
export const DiagramOverlayMount: ThreadMount = function DiagramOverlayMount() {
  const { source, close } = useOpenDiagramState();
  return source === null ? null : <MermaidOverlay source={source} onClose={close} />;
};
