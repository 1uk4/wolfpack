"use client";
// The Work reader (WK-06): `?item=<id>` opens one item in a panel over the table, which stays mounted so closing returns to it as it was.
// Desktop: a right-hand panel; phone: full screen. Esc closes through the shared Esc stack, so a popover above it (the Graduate popover) takes the key first.
import { ExternalLink, X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { registerCover } from "../../../shared/chat-bar/pane-area";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import { pushEscLayer } from "../../../shared/ui/dismiss";
import { hitArea } from "../../../shared/ui/hit-area";
import { cn } from "../../../shared/ui/cn";
import { zClass } from "../../../shared/ui/z-layers";
import { readerHash, workLinks } from "../links";
import { WorkDetailView } from "./detail";

export function WorkReader({ id }: { id: string }): ReactNode {
  const query = useHashQuery();
  const panel = useRef<HTMLDivElement | null>(null);
  const closeTo = readerHash(query, null);
  const close = useRef(() => goTo(closeTo));
  close.current = () => goTo(closeTo);
  // Take focus on open, give it back on close.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const pop = pushEscLayer(() => close.current());
    // A side panel, not a modal: the floating chat bar stays and centres on the column left of it.
    registerCover(panel.current);
    return () => {
      registerCover(null);
      pop();
      if (opener?.isConnected) opener.focus?.();
    };
  }, []);
  return (
    <div
      ref={panel}
      tabIndex={-1}
      role="dialog"
      aria-label="Work item reader"
      data-testid="work-reader"
      data-work={id}
      className={cn(
        "fixed inset-0 flex flex-col overflow-y-auto pb-safe border-border bg-background outline-none md:inset-y-0 md:left-auto md:right-0 md:w-[min(52rem,70vw)] md:border-l",
        zClass.sheet,
      )}
    >
      <div className="sticky top-0 z-10 flex shrink-0 items-center justify-end gap-1 border-b border-border bg-background/95 pt-safe pl-[max(0.5rem,var(--safe-left))] pr-[max(0.5rem,var(--safe-right))]">
        <a
          href={workLinks.item(id)}
          aria-label="Open as a page"
          title="Open as a page"
          className={cn("inline-flex min-h-11 min-w-11 items-center justify-center rounded-md hover:bg-accent", hitArea)}
        >
          <ExternalLink aria-hidden="true" className="size-4" />
        </a>
        <button
          type="button"
          data-testid="work-reader-close"
          aria-label="Close"
          onClick={() => close.current()}
          className={cn("inline-flex min-h-11 min-w-11 items-center justify-center rounded-md hover:bg-accent", hitArea)}
        >
          <X aria-hidden="true" className="size-5" />
        </button>
      </div>
      <WorkDetailView id={id} embedded />
    </div>
  );
}
