"use client";
// A small tooltip for icon-only controls: on hover and keyboard focus for a mouse, on a long press for a finger (which has no hover).
// The tip is portalled (above siblings, never clipped) and sits beside the control it labels.
import { useEffect, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { cn } from "./cn";
import { Popover, PopoverAnchor, PopoverContent } from "./popover";
import { createLongPress } from "./long-press";

type Side = "top" | "bottom" | "left" | "right";
export function Hint({
  label,
  side = "top",
  block = false,
  children,
}: {
  label: string;
  side?: Side;
  /** Fill the width of the parent (a full-width row). */ block?: boolean;
  children: ReactElement;
}): ReactNode {
  const [hover, setHover] = useState(false);
  const [pressed, setPressed] = useState(false);
  const press = useMemo(
    () =>
      createLongPress(
        () => setPressed(true),
        () => setPressed(false),
      ),
    [],
  );
  useEffect(() => press.dispose, [press]);
  const show = hover || pressed;
  return (
    <Popover open={show}>
      <PopoverAnchor asChild>
        <span
          className={cn("relative", block ? "flex w-full" : "inline-flex")}
          onPointerEnter={(e) => e.pointerType !== "touch" && setHover(true)}
          onPointerLeave={() => setHover(false)}
          onFocus={() => setHover(true)}
          onBlur={() => setHover(false)}
          onPointerDown={(e) => press.down(e)}
          onPointerMove={(e) => press.move(e)}
          onPointerUp={press.end}
          onPointerCancel={press.end}
          onClickCapture={(e) => {
            if (press.swallowClick()) {
              e.preventDefault();
              e.stopPropagation();
            }
          }}
        >
          {children}
        </span>
      </PopoverAnchor>
      <PopoverContent
        role="tooltip"
        side={side}
        align="center"
        sideOffset={6}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        onFocusOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={() => {
          setHover(false);
          setPressed(false);
        }}
        className="pointer-events-none w-auto overflow-visible whitespace-nowrap bg-card px-2 py-1 text-xs text-foreground"
      >
        {label}
      </PopoverContent>
    </Popover>
  );
}
