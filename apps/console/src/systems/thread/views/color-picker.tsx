"use client";
import { THREAD_COLORS, THREAD_COLOR_KEYS, type ThreadColor } from "@wolfpack/protocol";
import type { ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";
import { hitArea } from "../../../shared/ui/hit-area";
import { colorLabel } from "../model/thread-color";

/** The palette as a grid of swatches, plus Automatic (the colour derived from the thread id). `current` is the colour set on the thread. */
export function ColorPicker({
  current,
  disabled,
  onPick,
}: {
  current?: ThreadColor | undefined;
  disabled: boolean;
  onPick(color: ThreadColor | null): void;
}): ReactNode {
  return (
    <div data-testid="color-picker" className="grid w-max grid-cols-5 gap-3 p-3 md:gap-2">
      {THREAD_COLOR_KEYS.map((key) => (
        <button
          key={key}
          type="button"
          aria-label={colorLabel(key)}
          aria-pressed={current === key}
          disabled={disabled}
          onClick={() => onPick(key)}
          className={cn("flex size-7 items-center justify-center rounded-md hover:bg-muted disabled:opacity-50 before:-inset-2.5", hitArea)}
        >
          <span
            className={cn("size-6 rounded-full border border-border", current === key && "ring-2 ring-foreground ring-offset-2 ring-offset-popover")}
            style={{ backgroundColor: THREAD_COLORS[key] }}
          />
        </button>
      ))}
      <button
        type="button"
        aria-label="Automatic"
        aria-pressed={current === undefined}
        disabled={disabled}
        onClick={() => onPick(null)}
        className="col-span-5 min-h-11 rounded-md px-2 text-left text-sm hover:bg-muted disabled:opacity-50"
      >
        Automatic
      </button>
    </div>
  );
}
