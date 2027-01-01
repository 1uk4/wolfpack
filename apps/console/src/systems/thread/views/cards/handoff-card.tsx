"use client";
import type { ReactNode } from "react";
import { ArrowUpRight, GitBranch, TriangleAlert } from "lucide-react";
import { hashRoute } from "../../../../shared/manifest";
import { WorkIdChip } from "../../../../shared/ui/work-id-chip";
import { FIND_SKIP_ATTR } from "../../model/find-dom";
import { handoffCardText, type HandoffResult } from "../../model/handoff";

/** The thread a hand-off opened. The result names only its own id: the wolf prefix comes from `sitsIn`, else from the page's address. */
function threadHref(threadId: string, sitsIn: string | undefined): string {
  const here = sitsIn ?? (typeof window === "undefined" ? "" : (new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("id") ?? ""));
  const full = threadId.includes("/") || !here.includes("/") ? threadId : `${here.split("/")[0]}/${threadId}`;
  return hashRoute("/threads", { id: full });
}

/** A settled `thread_open` hand-off as a card: the work item, the thread and branch, and Open. */
export function HandoffCard({ handoff, threadId }: { handoff: HandoffResult; threadId?: string | undefined }): ReactNode {
  const text = handoffCardText(handoff);
  return (
    <div data-testid="handoff-card" className="my-1 flex w-full min-w-0 max-w-2xl flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-card p-3 text-sm">
      <div className="flex min-w-0 flex-1 basis-48 flex-col gap-1">
        <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{text.title}</span>
        <div className="flex min-w-0 items-center gap-2">
          <WorkIdChip id={handoff.workId} />
        </div>
        <div className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
          <GitBranch className="size-3 shrink-0" aria-hidden />
          <span className="min-w-0 truncate">{text.thread}</span>
        </div>
        {text.warning && (
          <div data-testid="handoff-card-warning" className="flex items-center gap-1.5 text-xs text-destructive">
            <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
            {text.warning}
          </div>
        )}
      </div>
      {/* A control, not content: find leaves it out, as it does a block's header. */}
      <a
        {...{ [FIND_SKIP_ATTR]: "" }}
        href={threadHref(handoff.threadId, threadId)}
        data-testid="handoff-card-open"
        className="inline-flex min-h-11 min-w-11 select-none items-center justify-center gap-1.5 rounded-lg border px-3 text-sm font-medium hover:bg-accent"
      >
        Open
        <ArrowUpRight className="size-4" aria-hidden />
      </a>
    </div>
  );
}
