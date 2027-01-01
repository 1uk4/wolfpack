"use client";
import type { CSSProperties, ReactNode } from "react";
import { useTopOffset } from "../../../shared/panes/use-top-offset";

/**
 * The graph page's box. The shell gives a page no definite height (main scrolls), so the page is sized to the viewport minus the phone tab bar
 * (main pads 4rem + safe-bottom); the desktop sidebar sits beside main, so there it is a full viewport minus the banner.
 * Whatever sits above the page (safe area, banner, pane header) is read from the section's place in the window and handed back through --banner-h.
 */
export function GraphFrame({ children }: { children: ReactNode }) {
  const [ref, top] = useTopOffset(true);
  return (
    <section
      ref={ref}
      style={{ "--banner-h": `${top}px` } as CSSProperties}
      className="flex h-[calc(var(--viewport-h)-4rem-var(--safe-bottom)-var(--banner-h))] min-h-0 w-full flex-col overflow-hidden md:h-[calc(var(--viewport-h)-var(--banner-h))]"
      aria-label="Graph"
    >
      {children}
    </section>
  );
}
