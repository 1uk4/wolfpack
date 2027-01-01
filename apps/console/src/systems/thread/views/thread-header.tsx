import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import type { WatchState } from "../api";
import { useHeldAnimation } from "../../../shared/ui/window-active";
import { ConnectionBadge } from "./connection-badge";

/**
 * The thread's header: back (phone only), the leading wolf mark, title, working or idle, and whether it is followed live.
 * R10: the actions menu slot. Context and pins live in the status panel. No git row, no feature progress.
 */
export function ThreadHeader({
  title,
  leading,
  working = false,
  state,
  timer,
  actions,
}: {
  title: string;
  leading?: ReactNode;
  working?: boolean;
  state: WatchState;
  timer?: ReactNode;
  actions?: ReactNode;
}): ReactNode {
  const held = useHeldAnimation();
  return (
    <header className="flex shrink-0 items-center gap-2 border-b border-border px-2 py-1 md:px-4">
      <a href="#/threads" aria-label="Back" className="flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-muted md:hidden">
        <ArrowLeft className="size-5" aria-hidden="true" />
      </a>
      {leading}
      <h1 title={title} className="min-w-0 max-w-[40%] truncate text-base font-medium">
        {title}
      </h1>
      <span data-testid="thread-working" style={held} {...(working ? { "data-ws-text": "" } : {})} className="text-xs text-muted-foreground">
        {working ? "Working…" : "Idle"}
      </span>
      {timer}
      <span className="flex-1" aria-hidden="true" />
      <ConnectionBadge state={state} />
      {actions}
    </header>
  );
}
