import { Loader2, Wifi, WifiOff } from "lucide-react";
import type { ReactNode } from "react";

export type WatchState = "loading" | "live" | "reconnecting" | "failed";

/** Whether the thread is being followed live. */
export function ConnectionBadge({ state }: { state: WatchState }): ReactNode {
	const label = { loading: "Loading", live: "Live", reconnecting: "Reconnecting", failed: "Not connected" }[state];
	const Icon = state === "live" ? Wifi : state === "failed" ? WifiOff : Loader2;
	return (
		<span role="status" className="inline-flex min-h-6 items-center gap-1 rounded-full border border-neutral-500/30 px-2 text-xs text-neutral-600 dark:text-neutral-300">
			<Icon className={`size-3 ${state === "loading" || state === "reconnecting" ? "animate-spin" : ""}`} aria-hidden="true" />
			{label}
		</span>
	);
}
