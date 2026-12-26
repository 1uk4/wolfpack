// What a diagram that would not draw shows: the reason, the source on demand, and a way to try again.
import type { ReactNode } from "react";
import { cn } from "../../../../shared/ui/cn";

export function MermaidError({ source, error, retry, className }: { source: string; error: string; retry: () => void; className?: string }): ReactNode {
  return (
    <div
      role="alert"
      data-testid="mermaid-error"
      className={cn("flex flex-col gap-2 rounded-xl border border-destructive bg-destructive/10 p-3 text-sm", className)}
    >
      <p className="font-medium text-destructive">Diagram failed to render</p>
      <p className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere] break-words">{error}</p>
      <details>
        <summary className="min-h-11 cursor-pointer text-xs text-muted-foreground md:min-h-0">Show diagram source</summary>
        <pre className="mt-1 overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs">{source}</pre>
      </details>
      <button
        type="button"
        onClick={retry}
        className="min-h-11 self-start rounded-md border border-input bg-background px-3 text-xs hover:bg-accent md:min-h-8"
      >
        Retry
      </button>
    </div>
  );
}
