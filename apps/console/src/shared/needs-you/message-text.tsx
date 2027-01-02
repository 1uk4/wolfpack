/**
 * The whole text of a wolf message request, behind a native disclosure (it announces its own state). Closed, it shows how the text starts, so
 * the owner never approves unseen. Plain text, never markup.
 */
import type { ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";

export function MessageText({ text, what = "message" }: { text: string; what?: string }): ReactNode {
  const start = text.slice(0, 200).replace(/\s+/g, " ").trim();
  return (
    <details className="group min-w-0 text-sm">
      <summary
        aria-label={`Read the whole ${what}: ${start}`}
        className="flex min-h-11 min-w-0 cursor-pointer list-none items-center gap-1.5 [&::-webkit-details-marker]:hidden"
      >
        <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 group-open:rotate-90" />
        <span data-testid="message-preview" className="min-w-0 flex-1 truncate group-open:hidden">
          {start}
        </span>
        <span className="hidden text-xs font-medium group-open:inline">Whole {what}</span>
      </summary>
      <p
        data-testid="message-text"
        role="region"
        aria-label={`Text of the ${what}`}
        // A scroll container: the keyboard needs focus on it to scroll.
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        className="max-h-[40vh] overflow-y-auto break-words whitespace-pre-wrap"
      >
        {text}
      </p>
    </details>
  );
}
