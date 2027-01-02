"use client";
// shadcn dropdown-menu (MIT) on radix-ui: portalled above panes, flips and shifts inside the viewport, height capped to the space left.
import { DropdownMenu as MenuPrimitive } from "radix-ui";
import { Check, ChevronRight } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "./cn";
import { zClass } from "./z-layers";

/** Esc closes the menu alone: the keydown stops here so a pane or sheet behind it (shared/ui/dismiss) does not also close. */
export const DropdownMenu = MenuPrimitive.Root;
export const DropdownMenuGroup = MenuPrimitive.Group;
export const DropdownMenuRadioGroup = MenuPrimitive.RadioGroup;
export const DropdownMenuSub = MenuPrimitive.Sub;

export function DropdownMenuTrigger(props: ComponentProps<typeof MenuPrimitive.Trigger>): ReactNode {
  return <MenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />;
}

export function DropdownMenuContent({
  className,
  sideOffset = 4,
  collisionPadding = 8,
  align = "end",
  onEscapeKeyDown,
  ...props
}: ComponentProps<typeof MenuPrimitive.Content>): ReactNode {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Content
        data-slot="dropdown-menu-content"
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        align={align}
        onEscapeKeyDown={(e) => {
          e.stopImmediatePropagation();
          onEscapeKeyDown?.(e);
        }}
        style={{ maxHeight: "var(--radix-dropdown-menu-content-available-height)" }}
        className={cn(
          zClass.popover,
          "min-w-44 max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain rounded-md border border-border bg-popover text-popover-foreground shadow-md",
          className,
        )}
        {...props}
      />
    </MenuPrimitive.Portal>
  );
}

const ITEM =
  "relative flex min-h-11 w-full cursor-default select-none items-center gap-2 px-3 text-left text-sm outline-none data-[highlighted]:bg-muted data-[disabled]:pointer-events-none data-[disabled]:opacity-50";

export function DropdownMenuItem({ className, ...props }: ComponentProps<typeof MenuPrimitive.Item>): ReactNode {
  return <MenuPrimitive.Item data-slot="dropdown-menu-item" className={cn(ITEM, className)} {...props} />;
}

export function DropdownMenuCheckboxItem({
  className,
  children,
  checkAtEnd,
  ...props
}: ComponentProps<typeof MenuPrimitive.CheckboxItem> & { checkAtEnd?: boolean }): ReactNode {
  return (
    <MenuPrimitive.CheckboxItem data-slot="dropdown-menu-checkbox-item" className={cn(ITEM, className)} {...props}>
      <span className={cn("flex size-4 shrink-0 items-center justify-center", checkAtEnd && "order-last ml-auto")}>
        <MenuPrimitive.ItemIndicator>
          <Check aria-hidden="true" className="size-4" />
        </MenuPrimitive.ItemIndicator>
      </span>
      {children}
    </MenuPrimitive.CheckboxItem>
  );
}

/** A radio item: the check shows only on the chosen one; the gap stays so labels line up. */
export function DropdownMenuRadioItem({ className, children, ...props }: ComponentProps<typeof MenuPrimitive.RadioItem>): ReactNode {
  return (
    <MenuPrimitive.RadioItem data-slot="dropdown-menu-radio-item" className={cn(ITEM, className)} {...props}>
      <span className="size-4 shrink-0">
        <MenuPrimitive.ItemIndicator>
          <Check aria-hidden="true" className="size-4" />
        </MenuPrimitive.ItemIndicator>
      </span>
      {children}
    </MenuPrimitive.RadioItem>
  );
}

export function DropdownMenuLabel({ className, ...props }: ComponentProps<typeof MenuPrimitive.Label>): ReactNode {
  return <MenuPrimitive.Label data-slot="dropdown-menu-label" className={cn("px-3 py-1 text-xs text-muted-foreground", className)} {...props} />;
}

export function DropdownMenuSeparator({ className, ...props }: ComponentProps<typeof MenuPrimitive.Separator>): ReactNode {
  return <MenuPrimitive.Separator data-slot="dropdown-menu-separator" className={cn("my-1 h-px bg-border", className)} {...props} />;
}

export function DropdownMenuSubTrigger({ className, children, ...props }: ComponentProps<typeof MenuPrimitive.SubTrigger>): ReactNode {
  return (
    <MenuPrimitive.SubTrigger data-slot="dropdown-menu-sub-trigger" className={cn(ITEM, className)} {...props}>
      {children}
      <ChevronRight aria-hidden="true" className="ml-auto size-4 shrink-0" />
    </MenuPrimitive.SubTrigger>
  );
}

export function DropdownMenuSubContent({ className, collisionPadding = 8, ...props }: ComponentProps<typeof MenuPrimitive.SubContent>): ReactNode {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.SubContent
        data-slot="dropdown-menu-sub-content"
        collisionPadding={collisionPadding}
        style={{ maxHeight: "var(--radix-dropdown-menu-content-available-height)" }}
        className={cn(
          zClass.popover,
          "min-w-44 max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain rounded-md border border-border bg-popover text-popover-foreground shadow-md",
          className,
        )}
        {...props}
      />
    </MenuPrimitive.Portal>
  );
}
