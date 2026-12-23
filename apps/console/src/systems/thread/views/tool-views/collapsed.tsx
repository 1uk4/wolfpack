"use client";

import { useState, type ReactNode } from "react";

/** A block capped at `max` items with a "show more" control (44px tall, so it is a phone-sized target). */
export function Collapsed<T>({ items, max = 12, children }: { items: readonly T[]; max?: number; children: (shown: readonly T[]) => ReactNode }) {
  const [full, setFull] = useState(false);
  const hidden = items.length - max;
  const shown = full || hidden <= 0 ? items : items.slice(0, max);
  return (
    <>
      {children(shown)}
      {hidden > 0 && (
        <button type="button" onClick={() => setFull((f) => !f)} className="inline-flex min-h-11 items-center px-1 text-[11px] underline">
          {full ? "show less" : `show more (${hidden})`}
        </button>
      )}
    </>
  );
}

/** A path that stays readable: the file name is bold, the folder dims, and long paths wrap instead of overflowing. */
export function PathText({ path }: { path: string }) {
  const cut = path.lastIndexOf("/") + 1;
  return (
    <span className="min-w-0 break-all font-mono text-[11px]">
      <span className="text-muted-foreground">{path.slice(0, cut)}</span>
      <span className="font-medium text-foreground">{path.slice(cut)}</span>
    </span>
  );
}
