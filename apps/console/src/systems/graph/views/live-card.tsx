"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BellIcon, ExternalLinkIcon, XIcon } from "lucide-react";
import type { OverlayCard, OverlayHit } from "./canvas/live-overlay";

export interface ShownCard {
  hit: OverlayHit;
  card: OverlayCard;
  pinned: boolean;
}

/** The small hover / tap card over a wolf, thread, subagent, ring or filed entry (a tooltip for a KB entry). A pinned card closes on any press outside it. */
export function LiveCard({ shown, onClose, onAction }: { shown: ShownCard | null; onClose: () => void; onAction: (c: OverlayCard) => void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const pinned = shown?.pinned === true;
  useEffect(() => {
    if (!pinned) return;
    const onDown = (e: PointerEvent) => {
      if (card.current && e.target instanceof Node && card.current.contains(e.target)) return;
      onClose();
    };
    // Deferred one tick so the press that pinned the card does not close it.
    const t = setTimeout(() => window.addEventListener("pointerdown", onDown, true), 0);
    return () => {
      clearTimeout(t);
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, [pinned, onClose]);
  const [width, setWidth] = useState(600);
  useLayoutEffect(() => {
    if (shown && wrap.current) setWidth(wrap.current.clientWidth);
  }, [shown]);
  const flip = shown ? shown.hit.sx > width - 250 : false;
  return (
    <div ref={wrap} className="pointer-events-none absolute inset-0 z-[5] overflow-hidden">
      {shown && shown.hit.item.kind === "kb" && shown.card.title !== "" && (
        <div
          role="tooltip"
          className="absolute max-w-[260px] truncate rounded-[10px] border border-border/50 bg-background/70 px-2.5 py-1.5 text-xs text-foreground shadow-md backdrop-blur-md"
          style={{ left: flip ? undefined : shown.hit.sx + 12, right: flip ? width - shown.hit.sx + 12 : undefined, top: Math.max(8, shown.hit.sy - 12) }}
        >
          {shown.card.title}
        </div>
      )}
      {shown && shown.hit.item.kind !== "kb" && (
        <div
          ref={card}
          className={`absolute w-56 rounded-[11px] border border-border/50 bg-background/70 p-2.5 text-xs shadow-lg backdrop-blur-md ${shown.pinned ? "pointer-events-auto" : ""}`}
          style={{ left: flip ? undefined : shown.hit.sx + 14, right: flip ? width - shown.hit.sx + 14 : undefined, top: Math.max(8, shown.hit.sy - 14) }}
        >
          <div className="flex items-start justify-between gap-2">
            {shown.card.title !== "" && <div className="min-w-0 truncate text-[13px] font-medium text-foreground">{shown.card.title}</div>}
            {shown.pinned && (
              <button
                type="button"
                aria-label="Close"
                className="-mr-1 -mt-0.5 flex min-h-11 min-w-11 items-center justify-center rounded text-muted-foreground hover:text-foreground md:min-h-6 md:min-w-6"
                onClick={onClose}
              >
                <XIcon className="size-3.5" />
              </button>
            )}
          </div>
          {shown.card.lines.map((l, i) => (
            <div key={i} className="mt-0.5 truncate text-muted-foreground">
              {l}
            </div>
          ))}
          {shown.pinned && shown.card.action && (
            <button
              type="button"
              className="mt-2 inline-flex min-h-11 items-center gap-1.5 rounded-md md:min-h-7 border border-border/60 px-2 py-1 text-foreground hover:bg-muted/60"
              onClick={() => onAction(shown.card)}
            >
              {shown.card.action.kind === "answer" ? <BellIcon className="size-3.5 text-amber-500" /> : <ExternalLinkIcon className="size-3.5" />}
              {shown.card.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
