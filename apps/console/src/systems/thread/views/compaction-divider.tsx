import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { MessageResponse } from "../../../shared/ui/message";

/** Marks where earlier conversation was summarised. The summary opens on demand. */
export function CompactionDivider({ summary, reason }: { summary: string; reason?: string }): ReactNode {
  return (
    <details data-testid="compaction-divider" className="group w-full text-xs text-muted-foreground">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 [&::-webkit-details-marker]:hidden">
        <span className="h-px flex-1 bg-border" />
        <span className="flex items-center gap-1">
          {reason === "fresh-start" ? "Fresh start from your handoff page" : `Earlier conversation was summarised${reason ? ` (${reason})` : ""}`}
          <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
        </span>
        <span className="h-px flex-1 bg-border" />
      </summary>
      <div className="mt-2 rounded-md border bg-muted/40 p-3 text-sm text-foreground">
        <MessageResponse>{summary}</MessageResponse>
      </div>
    </details>
  );
}
