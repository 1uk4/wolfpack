import type { ReactNode } from "react";

/** The thread page while the first read is in flight: a header bar and a few message-shaped blocks. */
export function ThreadSkeleton(): ReactNode {
  return (
    <div data-testid="thread-skeleton" role="status" aria-label="Loading thread" className="flex flex-col gap-6 p-4">
      <div className="ml-auto h-10 w-2/3 max-w-sm animate-pulse rounded-lg bg-muted" />
      <div className="flex flex-col gap-2">
        <div className="h-4 w-full max-w-xl animate-pulse rounded bg-muted" />
        <div className="h-4 w-5/6 max-w-lg animate-pulse rounded bg-muted" />
        <div className="h-4 w-2/3 max-w-md animate-pulse rounded bg-muted" />
      </div>
      <div className="ml-auto h-10 w-1/2 max-w-xs animate-pulse rounded-lg bg-muted" />
    </div>
  );
}
