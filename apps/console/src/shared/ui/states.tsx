// The one set of loading, empty and error states. Blocks (LoadingState, EmptyState, ErrorState) fit panes and lists; EmptyPage is the whole-page version (empty-page.tsx re-exports it).
import type { ReactNode } from "react";
import { cn } from "./cn";
import { PageLoader } from "./page-loader";

const BOX = "flex flex-col items-start gap-2 p-4 text-sm";

/** The page-level wolf-logo loader with the label as its caption. `inline` is the 24px version for panels and tabs. */
export function LoadingState({ label = "Loading", inline = false, className }: { label?: string; inline?: boolean; className?: string }): ReactNode {
  return <PageLoader label={label} caption={label} inline={inline} className={className} />;
}

export function EmptyState({ title, hint, className }: { title: string; hint?: string; className?: string }): ReactNode {
  return (
    <div className={cn(BOX, className)}>
      <p className="font-medium text-foreground">{title}</p>
      {hint ? <p className="text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function ErrorState({ message, detail, onRetry, className }: { message: string; detail?: string; onRetry?: () => void; className?: string }): ReactNode {
  return (
    <div role="alert" className={cn(BOX, className)}>
      <p className="text-destructive">{message}</p>
      {detail ? <p className="break-words text-xs text-muted-foreground">{detail}</p> : null}
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border px-3 hover:bg-accent"
        >
          Retry
        </button>
      ) : null}
    </div>
  );
}

export function EmptyPage({ title, note }: { title: string; note?: string }): ReactNode {
  return (
    <section className="flex flex-col gap-2 p-6">
      <h1 className="text-lg font-medium">{title}</h1>
      <p className="text-sm text-muted-foreground">{note ?? "Nothing here yet."}</p>
    </section>
  );
}
