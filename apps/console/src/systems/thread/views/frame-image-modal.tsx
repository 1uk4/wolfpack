"use client";
// Full-screen image viewer over the whole app (the sandboxed frame cannot use browser fullscreen). Fitted by default; click toggles natural size with scroll.
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "../../../shared/ui/cn";
import { backdropDismiss, pushEscLayer } from "../../../shared/ui/dismiss";
import { zClass } from "../../../shared/ui/z-layers";

const btn =
  "absolute grid size-11 place-items-center rounded-full bg-black/60 text-white hover:bg-black/80 focus-visible:outline-2 focus-visible:outline-white";

export function FrameImageModal({ srcs, start, onClose }: { srcs: string[]; start: number; onClose: () => void }): ReactNode {
  const [index, setIndex] = useState(start);
  const [full, setFull] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const latest = useRef(onClose);
  latest.current = onClose;
  const scrim = useRef<ReturnType<typeof backdropDismiss> | null>(null);
  scrim.current ??= backdropDismiss(() => latest.current());
  const many = srcs.length > 1;
  const step = (d: number) => {
    if (!many) return;
    setIndex((i) => (i + d + srcs.length) % srcs.length);
    setFull(false);
  };
  const stepRef = useRef(step);
  stepRef.current = step;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    root.current?.focus({ preventScroll: true });
    const pop = pushEscLayer(() => latest.current());
    const arrows = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") stepRef.current(-1);
      if (e.key === "ArrowRight") stepRef.current(1);
    };
    document.addEventListener("keydown", arrows);
    return () => {
      pop();
      document.removeEventListener("keydown", arrows);
      opener?.focus?.();
    };
  }, []);

  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label="Image"
      tabIndex={-1}
      data-testid="frame-image-modal"
      className={cn("fixed inset-0 bg-black/90 outline-none", zClass.modal, full ? "overflow-auto" : "flex items-center justify-center")}
    >
      <div aria-hidden="true" data-testid="frame-image-scrim" {...scrim.current} className="absolute inset-0 -z-10" />
      <button
        type="button"
        aria-label={full ? "Fit image to screen" : "Show image at full size"}
        onClick={() => setFull((f) => !f)}
        className={cn("block outline-none focus-visible:outline-2 focus-visible:outline-white", full ? "cursor-zoom-out" : "cursor-zoom-in")}
      >
        {/* oxlint-disable-next-line @next/next/no-img-element -- a data: URL from the frame; next/image cannot optimise it */}
        <img src={srcs[index]} alt="" data-testid="frame-image-modal-img" className={cn(full ? "max-w-none" : "max-h-app max-w-full object-contain")} />
      </button>
      <button type="button" aria-label="Close image" onClick={onClose} className={cn(btn, "right-3 top-3")}>
        <X className="size-5" />
      </button>
      {many && (
        <button type="button" aria-label="Previous image" onClick={() => step(-1)} className={cn(btn, "left-3 top-1/2 -translate-y-1/2")}>
          <ChevronLeft className="size-5" />
        </button>
      )}
      {many && (
        <button type="button" aria-label="Next image" onClick={() => step(1)} className={cn(btn, "right-3 top-1/2 -translate-y-1/2")}>
          <ChevronRight className="size-5" />
        </button>
      )}
    </div>,
    document.body,
  );
}
