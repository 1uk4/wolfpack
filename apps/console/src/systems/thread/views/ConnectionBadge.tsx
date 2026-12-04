import { Loader2, Wifi, WifiOff } from "lucide-react";
import type { ReactNode } from "react";
import type { WatchState } from "../api";

/** Whether the thread is being followed live: "Live" only once the stream is open. */
export function ConnectionBadge({ state }: { state: WatchState }): ReactNode {
	const label = { connecting: "Connecting", live: "Live", reconnecting: "Reconnecting", offline: "Not connected" }[state];
	const Icon = state === "live" ? Wifi : state === "offline" ? WifiOff : Loader2;
	return (
		<span role="status" aria-label={label} title={label} className="inline-flex min-h-6 shrink-0 items-center gap-1 rounded-full border border-neutral-500/30 px-1.5 text-xs md:px-2 text-neutral-600 dark:text-neutral-300">
			<Icon className={`size-3 ${state === "connecting" || state === "reconnecting" ? "animate-spin" : ""}`} aria-hidden="true" />
			<span className="hidden md:inline">{label}</span>
		</span>
	);
}
