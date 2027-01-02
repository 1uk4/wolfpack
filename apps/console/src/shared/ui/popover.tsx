"use client";
// shadcn popover (MIT) on radix-ui: portalled above panes, flips and shifts inside the viewport, height capped to the space left.
import { Popover as PopoverPrimitive } from "radix-ui";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "./cn";
import { zClass } from "./z-layers";

export const Popover = PopoverPrimitive.Root;
/** Positions the content on an element that is not a Popover.Trigger (a button with its own click logic). */
export const PopoverAnchor = PopoverPrimitive.Anchor;

export function PopoverTrigger(props: ComponentProps<typeof PopoverPrimitive.Trigger>): ReactNode {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

export function PopoverContent({
  className,
  sideOffset = 4,
  collisionPadding = 8,
  align = "start",
  onEscapeKeyDown,
  keepEscape,
  ...props
}: ComponentProps<typeof PopoverPrimitive.Content> & {
  keepEscape?: (target: EventTarget | null) => boolean;
}): ReactNode {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        align={align}
        onEscapeKeyDown={(e) => {
          if (keepEscape?.(e.target)) return e.preventDefault();
          e.stopImmediatePropagation();
          onEscapeKeyDown?.(e);
        }}
        style={{ maxHeight: "var(--radix-popover-content-available-height)" }}
        className={cn(
          zClass.popover,
          "w-[min(46rem,calc(100vw-1rem))] overflow-y-auto overscroll-contain rounded-md border border-border bg-popover text-popover-foreground shadow-md outline-none",
          className,
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  );
}
