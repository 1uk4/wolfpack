// Calls through the SDK client (shared/sdk), plus the source switch and the watch runner.
import type { ThreadDetail, ThreadEvent } from "@wolfpack/protocol";
import { sleep } from "./sleep";
import type { ThreadApi, ThreadSource, WatchState } from "./types";

export type { ResyncSignal, ThreadApi, ThreadFocus, ThreadSource, WatchOptions, WatchState } from "./types";
export { createSdkThreadApi, type SdkClient } from "./sdk";
export { createApiThreadApi } from "./fallback";

/** The value of the hub pref `console.thread-source`: "api" selects the old /api routes, anything else (or unset) the SDK. */
export function threadSourceFrom(value: unknown): ThreadSource {
	return value === "api" ? "api" : "sdk";
}

export function selectThreadApi(source: ThreadSource, adapters: { sdk: ThreadApi; api: ThreadApi }): ThreadApi {
	return source === "api" ? adapters.api : adapters.sdk;
}

export interface WatchRun {
	api: ThreadApi;
	id: string;
	onDetail(detail: ThreadDetail): void;
	onEvent(event: ThreadEvent): void;
	/** Connecting, live (the stream is open), reconnecting (waiting to reopen) or offline (it gave up). */
	onState?(state: WatchState): void;
	/** Called when the load or the stream fails for good; the run then ends. */
	onError?(error: unknown): void;
	/** Pause before a failed reload is retried; doubles per try. */
	retryDelayMs?: number;
	signal: AbortSignal;
}

const RELOAD_TRIES = 3;

/**
 * Follows a thread until `signal` aborts. Nothing reaches a callback once the signal is aborted.
 * SDK source: opens without a cursor and the first snapshot builds the view (the detail's numeric id shares no numbering with stream ids).
 * /api source: reads the thread first, and a `resync` reloads it; a failed reload is retried and never ends the watch.
 */
export async function runThreadWatch(run: WatchRun): Promise<void> {
	const { signal } = run;
	const load = async (): Promise<void> => {
		const detail = await run.api.getThread(run.id, { limit: 200 });
		if (!signal.aborted) run.onDetail(detail);
	};
	try {
		run.onState?.("connecting");
		if (!run.api.snapshotFirst) await load();
		if (signal.aborted) return;
		const events = run.api.watchThread(run.id, { signal, onState: (s) => { if (!signal.aborted) run.onState?.(s); } });
		for await (const e of events) {
			if (signal.aborted) return;
			if (e.type !== "resync") run.onEvent(e);
			else if (!run.api.snapshotFirst) {
				for (let n = 0; n < RELOAD_TRIES && !signal.aborted; n++) {
					try { await load(); break; } catch { await sleep((run.retryDelayMs ?? 1000) * 2 ** n, signal); }
				}
			}
		}
	} catch (e) {
		if (!signal.aborted) { run.onState?.("offline"); run.onError?.(e); }
	}
}
