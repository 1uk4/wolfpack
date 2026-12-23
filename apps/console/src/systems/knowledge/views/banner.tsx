"use client";
import { Library } from "lucide-react";
import type { ReactNode } from "react";

/** Shown in the desktop bundle when workerd's direct path answers: Knowledge reads the local mirror and cannot change anything. */
export function LocalCopyBanner(): ReactNode {
  return (
    <p
      role="status"
      className="mx-4 mt-2 flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300"
    >
      <Library aria-hidden="true" className="size-4 shrink-0" />
      Reading the local copy (read-only)
    </p>
  );
}
