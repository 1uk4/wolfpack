/** Where the Workspaces page hands a pinned change to the composer. The composer subscribes while mounted; with none mounted the pin waits. */
import type { PinBadge } from "./pin.ts";

type Sink = (b: PinBadge) => void;
let sink: Sink | null = null;
let waiting: PinBadge | null = null;

export function setPinSink(fn: Sink | null): void {
	sink = fn;
	if (fn && waiting) {
		const w = waiting;
		waiting = null;
		fn(w);
	}
}
/** True when a composer took the pin now. */
export function pinToComposer(b: PinBadge): boolean {
	if (sink) {
		sink(b);
		return true;
	}
	waiting = b;
	return false;
}
