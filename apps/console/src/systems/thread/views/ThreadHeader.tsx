import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import type { WatchState } from "../api";
import { ConnectionBadge } from "./ConnectionBadge";

/**
 * The thread's header: back (phone only), wolf colour dot, title, and whether it is followed live.
 * TODO R3: the pinned strip toggle. TODO R10: the actions menu and context chip. No git row, no feature progress.
 */
export function ThreadHeader({ title, wolf, hex, state }: { title: string; wolf?: string; hex: string; state: WatchState }): ReactNode {
	return (
		<header className="flex shrink-0 items-center gap-2 border-b border-border px-2 py-1 md:px-4">
			<a href="#/threads" aria-label="Back" className="flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-muted md:hidden">
				<ArrowLeft className="size-5" aria-hidden="true" />
			</a>
			<span data-testid="wolf-dot" title={wolf} className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: hex }} />
			<h1 className="min-w-0 flex-1 truncate text-base font-medium">{title}</h1>
			<ConnectionBadge state={state} />
		</header>
	);
}
