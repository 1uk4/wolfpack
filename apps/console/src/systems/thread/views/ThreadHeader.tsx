import { ArrowLeft, Search } from "lucide-react";
import type { ReactNode } from "react";
import type { WatchState } from "../api";
import { ConnectionBadge } from "./ConnectionBadge";

/**
 * The thread's header: back (phone only), the leading wolf mark, title, working or idle, and whether it is followed live.
 * TODO R3: the pinned strip toggle. R10: the actions menu slot. TODO R10: the context chip. No git row, no feature progress.
 */
export function ThreadHeader({ title, leading, working = false, state, onFind, findOpen, actions }: { title: string; leading?: ReactNode; working?: boolean; state: WatchState; onFind?: () => void; findOpen?: boolean; actions?: ReactNode }): ReactNode {
	return (
		<header className="flex shrink-0 items-center gap-2 border-b border-border px-2 py-1 md:px-4">
			<a href="#/threads" aria-label="Back" className="flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-muted md:hidden">
				<ArrowLeft className="size-5" aria-hidden="true" />
			</a>
			{leading}
			<h1 title={title} className="min-w-0 max-w-[40%] truncate text-base font-medium">{title}</h1>
			<span data-testid="thread-working" {...(working ? { "data-ws-text": "" } : {})} className="flex-1 text-xs text-muted-foreground">{working ? "Working…" : "Idle"}</span>
			{onFind && (
				<button type="button" aria-label="Find in thread" aria-pressed={findOpen === true} onClick={onFind} className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-muted">
					<Search className="size-5" aria-hidden="true" />
				</button>
			)}
			<ConnectionBadge state={state} />
			{actions}
		</header>
	);
}
