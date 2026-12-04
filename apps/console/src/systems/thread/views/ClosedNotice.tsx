"use client";
import type { ReactNode } from "react";

/** The owner closed this thread: the only reason the notice offers Reopen for. Any other reason (a graduation) is history. */
export const OWNER_CLOSED = "Closed by you";

const btn = "inline-flex min-h-11 items-center rounded-md border border-border px-3 text-sm hover:bg-muted disabled:opacity-50";

/** In the composer's place on a closed thread (on desktop it keeps the bottom 4rem clear: the collapsed bar's 48px round icon floats at the bottom centre): why it is closed, Reopen when the owner closed it, and Stop while a turn still runs. */
export function ClosedNotice({ reason, running, disabled, onReopen, onStop }: { reason?: string | undefined; running: boolean; disabled: boolean; onReopen(): void; onStop(): void }): ReactNode {
	return (
		<div data-testid="closed-notice" className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-3 md:pb-16">
			<p className="min-w-0 flex-1 text-sm"><strong className="font-medium">{reason && reason !== "" ? reason : "This thread is closed"}</strong></p>
			{running && <button type="button" disabled={disabled} onClick={onStop} className={btn}>Stop the running turn</button>}
			{reason === OWNER_CLOSED && <button type="button" disabled={disabled} onClick={onReopen} className={btn}>Reopen</button>}
		</div>
	);
}
