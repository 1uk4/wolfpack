"use client";
// TH-02.1/.5: the header's second row (28px): repo-less `base → branch` chips, a worktree badge, ±changed, ↑ahead, ↓behind.
// Renders nothing for a thread without a git workspace or while the read loads or fails. Data: the thread system's useThreadGit.
import { GitBranch } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { Popover, PopoverTrigger } from "../../../shared/ui/popover";
import { useThreadGit } from "../hooks";
import { middleTruncate } from "../model/git-label";
import { GitPopover } from "./git-popover";
import type { ThreadPageCtx } from "./extension-points";

export function ThreadGitRow({ ctx }: { ctx: Pick<ThreadPageCtx, "id"> & { snapshot?: ThreadPageCtx["snapshot"] } }): ReactNode {
  const q = useThreadGit(ctx.id);
  const [open, setOpen] = useState(false);
  const g = q.data;
  if (!g || !("branch" in g)) return null;
  const title = ctx.snapshot?.thread?.title ?? g.branch;
  return (
    <div data-testid="thread-git-row" className="flex h-7 shrink-0 items-center border-b border-border/60 px-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          data-testid="thread-git-button"
          className="flex min-w-0 max-w-full items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-muted max-md:min-h-11"
        >
          <GitBranch className="size-3 shrink-0" aria-hidden="true" />
          <span className="flex min-w-0 items-center overflow-hidden whitespace-pre font-mono">
            {g.base && (
              <>
                <span title={g.base} className="min-w-0 shrink truncate rounded border border-border px-1">
                  {middleTruncate(g.base)}
                </span>
                <span aria-hidden="true" className="shrink-0">
                  {" → "}
                </span>
              </>
            )}
            <span title={g.branch} className="min-w-0 truncate rounded border border-border bg-muted/40 px-1 text-foreground">
              {middleTruncate(g.branch)}
            </span>
          </span>
          {g.base && <span className="shrink-0 rounded border border-border px-1 text-[10px] uppercase tracking-wide">worktree</span>}
          {g.changed > 0 && (
            <span title="uncommitted files" className="shrink-0 tabular-nums">
              ±{g.changed}
            </span>
          )}
          {g.ahead > 0 && (
            <span title="ahead of base" className="shrink-0 tabular-nums">
              ↑{g.ahead}
            </span>
          )}
          {g.behind > 0 && (
            <span title="behind base" className="shrink-0 tabular-nums">
              ↓{g.behind}
            </span>
          )}
        </PopoverTrigger>
        <GitPopover git={g} title={title} />
      </Popover>
    </div>
  );
}
