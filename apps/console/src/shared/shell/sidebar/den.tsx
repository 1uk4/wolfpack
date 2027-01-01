"use client";
import { ChevronDown, ChevronRight, Moon } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { cn } from "../../ui/cn";
import { Hint } from "../../ui/hint";
import { WOLF_DRAG } from "../sidebar-parts";

export const dragsWolf = (e: { dataTransfer: DataTransfer }): boolean => Array.from(e.dataTransfer.types).includes(WOLF_DRAG);

/** The list's last row: the wolves hidden from it. Empty, it is only a drop area for the wolf being dragged. */
export function Den({
  count,
  needYou,
  open,
  dragging,
  onToggle,
  onDropWolf,
  children,
}: {
  count: number;
  needYou: number;
  open: boolean;
  dragging: boolean;
  onToggle: () => void;
  onDropWolf: (wolf: string) => void;
  children: ReactNode;
}): ReactNode {
  const [over, setOver] = useState(false);
  return (
    <div
      data-testid="den"
      onDragOver={(e) => {
        if (dragsWolf(e)) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDragEnd={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const w = e.dataTransfer.getData(WOLF_DRAG);
        if (!w) return;
        e.preventDefault();
        e.stopPropagation();
        onDropWolf(w);
      }}
      className={cn(
        "mt-2 shrink-0 rounded-xl transition-[background-color,box-shadow] duration-200 motion-reduce:transition-none",
        dragging && "border border-dashed border-ring",
        count === 0 && "sticky bottom-0 z-20 bg-background",
        over && "bg-accent ring-2 ring-ring",
      )}
    >
      {count === 0 ? (
        <p className="flex min-h-14 items-center justify-center gap-2 px-3 text-sm text-muted-foreground">
          <Moon className="size-4" aria-hidden="true" />
          Drop here to hide in the Den
        </p>
      ) : (
        <>
          <Hint label="Den: drop a wolf here to hide it" side="right" block>
            <button
              type="button"
              data-testid="den-toggle"
              aria-expanded={open}
              onClick={onToggle}
              className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm text-muted-foreground hover:bg-accent"
            >
              {open ? <ChevronDown className="size-3" aria-hidden="true" /> : <ChevronRight className="size-3" aria-hidden="true" />}
              <Moon className="size-4" aria-hidden="true" />
              <span>Den</span>
              <span data-testid="den-count" className="text-xs">
                {count}
                <span className="sr-only"> wolves in Den</span>
              </span>
              {needYou > 0 ? (
                <span data-testid="den-badge" className="ml-auto rounded-full bg-primary px-1.5 text-xs font-medium text-primary-foreground">
                  {needYou}
                  <span className="sr-only"> need you</span>
                </span>
              ) : null}
            </button>
          </Hint>
          {open ? <div className="px-1 pb-1.5">{children}</div> : null}
        </>
      )}
    </div>
  );
}
