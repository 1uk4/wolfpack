// Calls through the SDK client (shared/sdk), plus the source switch and the watch runner.
import type { ThreadDetail, ThreadEvent } from "@wolfpack/protocol";
import { sleep } from "./sleep";
import type { ThreadApi, ThreadSource, WatchState } from "./types";

export type { ResyncSignal, ThreadApi, ThreadFocus, ThreadSource, WatchOptions, WatchState } from "./types";
export { createSdkThreadApi, type SdkClient } from "./sdk";
import { createSdkThreadApi, type SdkClient } from "./sdk";
import { createApiThreadApi } from "./fallback";
export { createApiThreadApi } from "./fallback";
export { createSettingsWriter } from "./settings";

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
	/** SDK source only: how long to wait for the first snapshot before reading the detail instead (default 3 s). */
	snapshotWaitMs?: number;
	signal: AbortSignal;
}

const RELOAD_TRIES = 3;

/** The first page: 25 messages. */
export const FIRST_PAGE = 25;
/** Reaching back for a compaction stops here, so a never-compacted thread does not load whole. */
const FIRST_PAGE_CAP = 200;

/**
 * The newest page of a thread: the larger of 25 messages and everything since the newest compaction (TH-10.4).
 * Older pages are read through `before` until a compaction marker is in hand, the start is reached or the cap is hit; `hasMore` is the last read's.
 */
export async function getNewestPage(api: ThreadApi, id: string): Promise<ThreadDetail> {
	const detail = await api.getThread(id, { limit: FIRST_PAGE });
	let messages = detail.messages;
	let hasMore = (detail as { hasMore?: boolean }).hasMore === true;
	while (hasMore && messages.length < FIRST_PAGE_CAP && messages[0] && !messages.some((m) => (m as { compaction?: unknown }).compaction)) {
		const older = await api.getThread(id, { limit: FIRST_PAGE, before: messages[0].id });
		if (older.messages.length === 0) { hasMore = false; break; }
		messages = [...older.messages, ...messages];
		hasMore = (older as { hasMore?: boolean }).hasMore === true;
	}
	return messages === detail.messages ? detail : ({ ...detail, messages, hasMore } as ThreadDetail);
}

/**
 * Follows a thread until `signal` aborts. Nothing reaches a callback once the signal is aborted.
 * SDK source: opens without a cursor and the first snapshot builds the view (the detail's numeric id shares no numbering with stream ids).
 * If no snapshot arrives within snapshotWaitMs, or the stream fails first, the detail is read once and shown; a snapshot arriving later replaces it.
 * /api source: reads the thread first, and a `resync` reloads it; a failed reload is retried and never ends the watch.
 */
export async function runThreadWatch(run: WatchRun): Promise<void> {
	const { signal } = run;
	const load = async (): Promise<void> => {
		const detail = await getNewestPage(run.api, run.id);
		if (!signal.aborted) run.onDetail(detail);
	};
	let snapshotSeen = false;
	let fellBack = false;
	// The stream is silent or failed: show the detail once. Dropped when a snapshot got there first or the run ended.
	// `report`: the stream is still silent, so a detail that fails (a bad status, a body that fails the schema) is the load failure and is reported.
	const fallBack = async (report: boolean): Promise<void> => {
		if (fellBack || snapshotSeen || signal.aborted) return;
		fellBack = true;
		try {
			const detail = await getNewestPage(run.api, run.id);
			if (!signal.aborted && !snapshotSeen) { run.onDetail(detail); if (report) run.onState?.("live"); } // the stream is silent but the hub answered: not "Reconnecting"
		} catch (e) {
			if (report && !signal.aborted && !snapshotSeen) run.onError?.(e); // else the stream's own failure is what gets reported
		}
	};
	const timer = run.api.snapshotFirst ? setTimeout(() => { if (!signal.aborted && !snapshotSeen) { run.onState?.("reconnecting"); void fallBack(true); } }, run.snapshotWaitMs ?? 3000) : undefined;
	try {
		run.onState?.("connecting");
		if (!run.api.snapshotFirst) await load();
		if (signal.aborted) return;
		const events = run.api.watchThread(run.id, { signal, onState: (s) => { if (!signal.aborted) run.onState?.(s); } });
		for await (const e of events) {
			if (signal.aborted) return;
			if (e.type === "snapshot") { snapshotSeen = true; clearTimeout(timer); }
			if (e.type !== "resync") run.onEvent(e);
			else if (!run.api.snapshotFirst) {
				for (let n = 0; n < RELOAD_TRIES && !signal.aborted; n++) {
					try { await load(); break; } catch { await sleep((run.retryDelayMs ?? 1000) * 2 ** n, signal); }
				}
			}
		}
	} catch (e) {
		if (!signal.aborted) {
			if (run.api.snapshotFirst) await fallBack(false);
			if (!signal.aborted) { run.onState?.("offline"); run.onError?.(e); }
		}
	} finally {
		clearTimeout(timer);
	}
}

const sdkApis = new WeakMap<object, ThreadApi>();
let routeApi: ThreadApi | null = null;
/**
 * The ONE thread api per client for a source. The session registry keys a session on the api object, so the page and the floating bar
 * must receive the same instance; each building its own gave two sessions and a sent message never reached the page.
 */
export function sharedThreadApi(source: ThreadSource, client: SdkClient): ThreadApi {
	if (source === "api") return (routeApi ??= createApiThreadApi());
	let a = sdkApis.get(client as object);
	if (!a) sdkApis.set(client as object, (a = createSdkThreadApi(client)));
	return a;
}
