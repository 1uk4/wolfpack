"use client";
// Filters: a "Filters (n)" button and a bottom sheet with a draft on a phone; the same fields inline and live from md up.
import { SlidersHorizontal } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "./cn";
import { Sheet } from "./sheet";
import { useIsWide } from "./use-media";

export interface FilterSheetProps<T extends object> {
  value: T;
  /** The cleared filters; Reset applies this. */
  empty: T;
  onApply: (next: T) => void;
  title?: string;
  /** Active filter count for the trigger. Default: values that are not empty. */
  countActive?: (value: T) => number;
  /** The fields. Read from `draft`, write through `patch`. */
  children: (draft: T, patch: (part: Partial<T>) => void) => ReactNode;
  className?: string;
}

const defaultCount = (v: object) => Object.values(v).filter((x) => x != null && x !== "" && !(Array.isArray(x) && x.length === 0)).length;
const BTN = "inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-md border border-border px-3 text-sm hover:bg-accent";

export function FilterSheet<T extends object>({
  value,
  empty,
  onApply,
  title = "Filters",
  countActive = defaultCount,
  children,
  className,
}: FilterSheetProps<T>): ReactNode {
  const wide = useIsWide();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<T>(value);

  if (wide) return <div className={cn("flex flex-wrap items-end gap-2", className)}>{children(value, (part) => onApply({ ...value, ...part }))}</div>;

  const n = countActive(value);
  const close = () => setOpen(false);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setDraft(value);
          setOpen(true);
        }}
        className={cn(BTN, className)}
      >
        <SlidersHorizontal aria-hidden="true" className="size-4" />
        {n > 0 ? `${title} (${n})` : title}
      </button>
      <Sheet
        open={open}
        onClose={close}
        title={title}
        footer={
          <>
            <button
              type="button"
              className={BTN}
              onClick={() => {
                onApply(empty);
                close();
              }}
            >
              Reset
            </button>
            <button
              type="button"
              className={cn(BTN, "border-transparent bg-primary text-primary-foreground hover:bg-primary/90")}
              onClick={() => {
                onApply(draft);
                close();
              }}
            >
              Apply
            </button>
          </>
        }
      >
        <div className="flex flex-col gap-3">{children(draft, (part) => setDraft((d) => ({ ...d, ...part })))}</div>
      </Sheet>
    </>
  );
}
