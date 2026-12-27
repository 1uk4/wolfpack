"use client";
// Button and IconButton, ported from the shadcn button (MIT) with the console's tokens. Compact visible size, 44px hit area on a phone.
import { Slot } from "radix-ui";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "./cn";

export type ButtonVariant = "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";
export type ButtonSize = "default" | "xs" | "sm" | "lg";

const BASE =
  "relative inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-colors duration-(--motion-fast) outline-none focus-visible:border-ring disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 min-h-(--hit) md:min-h-0";

const VARIANT: Record<ButtonVariant, string> = {
  default: "bg-primary text-primary-foreground hover:bg-primary/90",
  destructive: "bg-destructive text-foreground hover:bg-destructive/90",
  outline: "border border-input bg-background hover:bg-accent",
  secondary: "bg-secondary text-foreground hover:bg-secondary/80",
  ghost: "hover:bg-accent",
  link: "text-primary underline-offset-4 hover:underline",
};

const SIZE: Record<ButtonSize, string> = {
  default: "md:h-(--control-h) px-4 py-2",
  xs: "md:h-(--control-h-xs) gap-1 px-2 text-xs [&_svg:not([class*='size-'])]:size-3",
  sm: "md:h-(--control-h-sm) gap-1.5 px-3",
  lg: "md:h-(--control-h-lg) px-6",
};

export function buttonClass(variant: ButtonVariant = "default", size: ButtonSize = "default", className?: string): string {
  return cn(BASE, VARIANT[variant], SIZE[size], className);
}

export type ButtonProps = ComponentProps<"button"> & { variant?: ButtonVariant; size?: ButtonSize; asChild?: boolean };

export function Button({ className, variant = "default", size = "default", asChild = false, type, ...props }: ButtonProps): ReactNode {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      type={asChild ? undefined : (type ?? "button")}
      className={buttonClass(variant, size, className)}
      {...props}
    />
  );
}

/** A square icon button. `label` is required: an icon alone is not a name. */
export function IconButton({
  label,
  className,
  variant = "ghost",
  children,
  ...props
}: Omit<ButtonProps, "size" | "aria-label" | "asChild"> & { label: string }): ReactNode {
  return (
    <Button
      {...props}
      variant={variant}
      aria-label={label}
      title={props.title ?? label}
      className={cn("min-w-(--hit) px-0 md:size-(--control-h) md:min-w-0", className)}
    >
      {children}
    </Button>
  );
}
