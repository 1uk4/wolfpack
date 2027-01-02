"use client";
import type { ReactNode } from "react";
import { useFrameNeedsYou } from "./frame-data";

/** How many things wait for the owner, as the hub counts them. Nothing at zero. */
export function NavCount({ className }: { className: string }): ReactNode {
  const { load } = useFrameNeedsYou();
  const total = load.status === "ready" ? load.data.counts.total : 0;
  if (!(total > 0)) return null;
  return (
    <span data-testid="needs-you-count" className={`${className} rounded-full bg-primary px-1.5 text-xs font-medium normal-case text-primary-foreground`}>
      {total}
    </span>
  );
}
