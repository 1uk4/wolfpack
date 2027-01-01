"use client";
import { useId, useState, type MouseEvent, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "../../../../shared/ui/cn";

/**
 * A delivery block (sub-agent or thread message) starts collapsed (unless find opens it): only its label line shows. The chevron (a real button,
 * so Enter and Space work) or a click anywhere else on the line toggles the body; the line's own links and buttons
 * (the sub-agent name, the work id chip, Open thread) keep their clicks; mark any other such holder data-no-toggle.
 */
export function useDeliveryToggle(
  testId: string,
  defaultOpen = false,
): { open: boolean; bodyId: string; onLine: (e: MouseEvent<HTMLElement>) => void; chevron: ReactNode } {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  const onLine = (e: MouseEvent<HTMLElement>) => {
    const target = e.target as Element;
    // A portal (the chip's hover card) bubbles through React: only clicks inside the line's own DOM count.
    if (!e.currentTarget.contains(target)) return;
    if (target.closest("a, button, [data-work-id], [data-no-toggle]")) return;
    setOpen((o) => !o);
  };
  const chevron = (
    <button
      type="button"
      data-testid={`${testId}-toggle`}
      aria-expanded={open}
      aria-controls={bodyId}
      aria-label={open ? "Collapse" : "Expand"}
      onClick={() => setOpen((o) => !o)}
      className="hit-area inline-flex size-4 shrink-0 items-center justify-center rounded-sm hover:text-foreground"
    >
      <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} aria-hidden />
    </button>
  );
  return { open, bodyId, onLine, chevron };
}
