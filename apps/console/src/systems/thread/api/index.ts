// Calls through the SDK client (shared/sdk), plus the source switch and the watch runner.
import type { ThreadDetail, ThreadEvent } from "@wolfpack/protocol";
import type { ThreadApi, ThreadSource } from "./types";

export type { ResyncSignal, ThreadApi, ThreadFocus, ThreadSource, WatchOptions } from "./types";
export { createSdkThreadApi, type SdkThreads } from "./sdk";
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
	/** Called when a load or the stream fails for good (a refusal); the run then ends. */
	onError?(error: unknown): void;
	signal: AbortSignal;
}

/** Loads the thread, then follows its events until `signal` aborts. A `resync` from the stream refetches the thread. */
export async function runThreadWatch(run: WatchRun): Promise<void> {
	const load = async () => run.onDetail(await run.api.getThread(run.id, { limit: 200 }));
	try {
		await load();
		for await (const e of run.api.watchThread(run.id, { signal: run.signal })) {
			if (run.signal.aborted) return;
			if (e.type === "resync") await load();
			else run.onEvent(e);
		}
	} catch (e) {
		if (!run.signal.aborted) run.onError?.(e);
	}
}
