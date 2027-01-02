"use client";
import type { ReactNode } from "react";
import { friendlyLoadError } from "../../../shared/friendly-error";
import type { QueryShape } from "../../../shared/query/hooks";
import { ErrorState, LoadingState } from "../../../shared/ui/states";

/** A section's body: its own loading and failed states, so one failure leaves the others working. */
export function Loaded<T>({ q, what, children }: { q: QueryShape<T>; what: string; children: (data: T) => ReactNode }): ReactNode {
  if (q.data !== undefined) return children(q.data);
  if (q.error) return <ErrorState message={friendlyLoadError(q.error, what)} onRetry={() => void q.refresh()} />;
  return <LoadingState label={`Loading ${what}`} inline />;
}

export function Panel({ title, wide, children }: { title: string; wide?: boolean; children: ReactNode }): ReactNode {
  return (
    <section className={`hud-corners us-panel${wide ? " us-wide" : ""}`} aria-label={title}>
      <h2 className="hud-lab us-lab us-h">{title}</h2>
      {children}
    </section>
  );
}

export const Empty = () => <p className="us-mute">No usage</p>;
