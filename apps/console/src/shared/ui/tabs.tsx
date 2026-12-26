"use client";
// One tabs / segmented control for in-page sections (prompt graphs, activity, side panels). For tabs that are hash links, see Tabs in page.tsx.
// `compact` is the small activity-strip look; the default is the page look (44px on a phone).
import type { KeyboardEvent, ReactNode } from "react";
import { cn } from "./cn";

export interface TabItem {
  id: string;
  label: ReactNode;
  /** Id of the panel this tab controls (aria-controls). */
  controls?: string;
}

export function Tabs({
  label,
  items,
  value,
  onChange,
  compact = false,
  variant = "pills",
  className,
}: {
  label: string;
  items: readonly TabItem[];
  value: string;
  onChange: (id: string) => void;
  compact?: boolean;
  /** `segmented`: equal-width full-row segments (side-panel section pickers). */ variant?: "pills" | "segmented";
  className?: string;
}): ReactNode {
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (items.length === 0) return;
    const at = Math.max(
      0,
      items.findIndex((t) => t.id === value),
    );
    const to =
      e.key === "ArrowRight"
        ? (at + 1) % items.length
        : e.key === "ArrowLeft"
          ? (at - 1 + items.length) % items.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? items.length - 1
              : -1;
    if (to < 0) return;
    e.preventDefault();
    onChange(items[to]!.id);
    // Focus follows the selection (roving tabindex): the new tab is focused as soon as it is the tabbable one.
    const tabs = e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]');
    tabs[to]?.focus({ preventScroll: true });
  };
  return (
    // oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- the tabs inside are the focusable parts (roving tabindex)
    <div
      role="tablist"
      aria-label={label}
      onKeyDown={onKey}
      style={variant === "segmented" ? { gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` } : undefined}
      className={cn(variant === "segmented" ? "grid gap-1" : "flex min-w-0 items-center gap-1 overflow-x-auto", className)}
    >
      {items.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={t.id === value}
          aria-controls={t.controls}
          tabIndex={t.id === value ? 0 : -1}
          onClick={() => onChange(t.id)}
          className={cn(
            "inline-flex shrink-0 items-center rounded-md outline-none transition-colors duration-(--motion-fast) focus-visible:border-ring",
            variant === "segmented"
              ? "min-h-11 min-w-0 justify-center px-1 text-sm"
              : compact
                ? "min-h-(--hit) px-1.5 text-xs md:min-h-0 md:py-0.5"
                : "min-h-(--hit) px-3 text-sm md:min-h-(--control-h-sm)",
            variant === "segmented"
              ? t.id === value
                ? "bg-foreground/10"
                : ""
              : t.id === value
                ? "bg-muted font-medium text-foreground"
                : "text-muted-foreground hover:text-foreground",
          )}
        >
          {variant === "segmented" ? <span className="truncate">{t.label}</span> : t.label}
        </button>
      ))}
    </div>
  );
}
