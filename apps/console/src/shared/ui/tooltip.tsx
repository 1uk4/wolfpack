"use client";
// shadcn tooltip (MIT) tuned like the old console: a quiet accent chip, no arrow, offset 6, opens after a rest, cannot be hovered.
import { Tooltip as TooltipPrimitive } from "radix-ui";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "./cn";
import { zClass } from "./z-layers";

/** The rest delay (ms): shared by hover and focus opens. */
export const TOOLTIP_DELAY_MS = 500;

export function TooltipProvider({ delayDuration = TOOLTIP_DELAY_MS, ...props }: ComponentProps<typeof TooltipPrimitive.Provider>): ReactNode {
  return <TooltipPrimitive.Provider data-slot="tooltip-provider" delayDuration={delayDuration} {...props} />;
}
export function Tooltip({ disableHoverableContent = true, ...props }: ComponentProps<typeof TooltipPrimitive.Root>): ReactNode {
  return <TooltipPrimitive.Root data-slot="tooltip" disableHoverableContent={disableHoverableContent} {...props} />;
}
export function TooltipTrigger(props: ComponentProps<typeof TooltipPrimitive.Trigger>): ReactNode {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}
export function TooltipContent({ className, sideOffset = 6, children, ...props }: ComponentProps<typeof TooltipPrimitive.Content>): ReactNode {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(zClass.toast, "w-fit rounded-md bg-accent px-2 py-1 text-xs text-foreground/85 text-balance", className)}
        {...props}
      >
        {children}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}
