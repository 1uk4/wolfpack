"use client";
import { GitBranch } from "lucide-react";
import type { ReactNode } from "react";

/**
 * TH-02.4 branch graph. GAP: the v1 API has no branch-history read (no GET /v1/threads/:id/git/graph), so the swimlanes cannot be drawn.
 * Shown as a disabled control labelled with the missing op; nothing is faked.
 */
export function BranchGraph(): ReactNode {
  return (
    <button
      type="button"
      disabled
      aria-label="Branch history"
      title="Needs a branch-history read the hub does not have yet"
      className="flex min-h-11 w-full items-center gap-2 rounded-md border border-dashed border-border px-2 text-xs text-muted-foreground opacity-60 md:min-h-8"
    >
      <GitBranch className="size-3.5" aria-hidden="true" />
      Branch history (not available yet)
    </button>
  );
}
