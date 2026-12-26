/** The whole text of a wolf message request, behind a native disclosure (it announces its own state). Plain text, never markup. */
import type { ReactNode } from "react";

export function MessageText({ text }: { text: string }): ReactNode {
  return (
    <details className="min-w-0 text-sm">
      <summary className="flex min-h-11 cursor-pointer items-center text-xs font-medium">Read the whole message</summary>
      <p data-testid="message-text" className="max-h-[40vh] overflow-y-auto break-words whitespace-pre-wrap">
        {text}
      </p>
    </details>
  );
}
