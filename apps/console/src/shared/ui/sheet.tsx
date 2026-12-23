"use client";
// A bottom sheet on a phone and a right-hand panel from md up. Esc and scrim go through dismiss.ts; focus moves in on open and back on close.
import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "./cn";
import { backdropDismiss, pushEscLayer } from "./dismiss";
import { hitArea } from "./hit-area";
import { useIsWide } from "./use-media";
import { zClass } from "./z-layers";

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  /** A fixed row under the title (a tab row); it does not scroll. A phone sheet with one is 70dvh tall, so the page stays in view behind it. */
  header?: ReactNode;
  /** Force the layout (the catalogue shows both); default follows the viewport. */
  layout?: "side" | "bottom";
  /** Render in place, filling the nearest positioned ancestor, instead of a portal over the viewport (the catalogue's mock page). */
  contained?: boolean;
  /** Phone bottom sheet only: a short sheet that leaves the page visible and usable above it (no scrim). */
  peek?: boolean;
  /** With `peek`: the grabber becomes a button that raises or lowers the sheet. */
  onPeekToggle?: () => void;
}

export function Sheet({
  open,
  onClose,
  title,
  children,
  footer,
  header,
  layout: forced,
  contained = false,
  peek: peekIn = false,
  onPeekToggle,
}: SheetProps): ReactNode {
  const wide = useIsWide();
  const titleId = useId();
  const panel = useRef<HTMLDivElement | null>(null);
  const latest = useRef(onClose);
  latest.current = onClose;
  const scrim = useRef<ReturnType<typeof backdropDismiss> | null>(null);
  scrim.current ??= backdropDismiss(() => latest.current());

  const peekNow = peekIn && (forced ?? (wide ? "side" : "bottom")) !== "side";
  useEffect(() => {
    if (!open || peekNow) return;
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.focus({ preventScroll: true });
    const pop = pushEscLayer(() => latest.current());
    return () => {
      pop();
      opener?.focus?.();
    };
  }, [open, peekNow]);

  if (!open || typeof document === "undefined") return null;
  const layout = forced ?? (wide ? "side" : "bottom");
  const side = layout === "side";
  const peek = peekIn && !side;
  const node = (
    <div
      data-sheet-scrim=""
      aria-hidden={undefined}
      {...(peek ? {} : scrim.current)}
      style={{ animation: "wp-sheet-fade var(--motion-base) linear" }}
      className={cn(
        peek ? "pointer-events-none" : "bg-black/40",
        contained ? "absolute inset-0 z-10" : cn("fixed inset-0", zClass.sheet),
        side ? "flex justify-end" : "flex items-end",
      )}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal={peek ? undefined : "true"}
        aria-label={header ? title : undefined}
        aria-labelledby={header ? undefined : titleId}
        tabIndex={-1}
        data-layout={layout}
        style={side ? undefined : { paddingBottom: "max(1rem, var(--safe-bottom))", animation: "wp-sheet-up var(--motion-slow) var(--ease-settle)" }}
        className={cn(
          "flex flex-col overflow-hidden border-border bg-popover text-foreground outline-none",
          peek && "pointer-events-auto",
          side
            ? "h-full w-96 max-w-full border-l pt-safe pb-safe"
            : peek
              ? "h-[calc(var(--dvh)*0.3)] w-full rounded-t-2xl border-t"
              : header
                ? "h-[calc(var(--dvh)*0.7)] w-full rounded-t-2xl border-t"
                : "max-h-[calc(var(--dvh)*0.85)] w-full rounded-t-2xl border-t",
        )}
      >
        {side ? null : onPeekToggle ? (
          <button
            type="button"
            data-grabber=""
            aria-label={peek ? "Raise the sheet" : "Lower the sheet"}
            onClick={onPeekToggle}
            className="flex min-h-6 w-full shrink-0 items-center justify-center outline-none focus-visible:bg-accent"
          >
            <span aria-hidden="true" className="block h-1 w-9 rounded-full bg-muted-foreground/40" />
          </button>
        ) : (
          <div data-grabber="" aria-hidden="true" className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-muted-foreground/40" />
        )}
        <div className={cn("flex shrink-0 items-center justify-between gap-2", side ? "h-(--header-h) border-b border-border px-4" : "p-4 pb-3")}>
          {header ? (
            <div className="min-w-0 flex-1">{header}</div>
          ) : (
            <h2 id={titleId} className="text-base font-medium">
              {title}
            </h2>
          )}
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className={cn("inline-flex min-h-11 min-w-11 items-center justify-center rounded-md hover:bg-accent", hitArea)}
          >
            <X aria-hidden="true" className="size-5" />
          </button>
        </div>
        <div className={cn("min-h-0 flex-1 overflow-y-auto px-4 pb-3", header && "pt-1")}>{children}</div>
        {footer ? <div className="flex w-full shrink-0 flex-wrap justify-end gap-2 border-t border-border bg-popover px-4 py-3">{footer}</div> : null}
      </div>
    </div>
  );
  return contained ? node : createPortal(node, document.body);
}
