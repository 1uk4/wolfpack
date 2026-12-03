// The thread reads over the SDK's typed /v1 client (shared/sdk). Resumes with `cursor` only: the SDK client sends it as Last-Event-ID.
import type { AnyThreadSummary, ThreadDetail, ThreadEvent } from "@wolfpack/protocol";
import type { ResyncSignal, ThreadApi, ThreadFocus, WatchOptions } from "./types";

/** The slice of the V1 client this wrapper uses (a fake stands in for it in tests). */
export interface SdkThreads {
	threads: {
		list(args?: { query?: { wolf?: string; limit?: number } }): Promise<{ items: unknown[] }>;
		get(args: { path: { id: string }; query?: { limit?: number } }): Promise<unknown>;
		getFocus(args: { path: { id: string } }): Promise<ThreadFocus>;
		stream(args: { path: { id: string } }, opts?: { signal?: AbortSignal; lastEventId?: string; onEventId?: (id: string) => void }): AsyncIterable<unknown>;
	};
}

export interface SdkOptions {
	/** Pause before a closed or dropped stream is reopened. */
	reopenDelayMs?: number;
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
	new Promise((done) => {
		const t = setTimeout(done, ms);
		signal?.addEventListener("abort", () => { clearTimeout(t); done(); }, { once: true });
	});

export function createSdkThreadApi(client: SdkThreads, options: SdkOptions = {}): ThreadApi {
	const delay = options.reopenDelayMs ?? 1000;
	return {
		async listThreads(wolf) {
			const page = await client.threads.list(wolf ? { query: { wolf } } : undefined);
			return page.items as AnyThreadSummary[];
		},
		async getThread(id, opts) {
			return (await client.threads.get({ path: { id }, ...(opts?.limit ? { query: { limit: opts.limit } } : {}) })) as ThreadDetail;
		},
		getThreadFocus: (id) => client.threads.getFocus({ path: { id } }),
		/**
		 * Events of one thread. The stream ends at each turn-end and on a drop; both reopen from the last cursor seen, until `signal` aborts.
		 * A stale cursor is answered by the server with a snapshot (or resync), which comes through as an event.
		 */
		async *watchThread(id, opts: WatchOptions = {}): AsyncGenerator<ThreadEvent | ResyncSignal> {
			let cursor = opts.cursor;
			while (!opts.signal?.aborted) {
				try {
					for await (const e of client.threads.stream({ path: { id } }, { ...(opts.signal ? { signal: opts.signal } : {}), ...(cursor !== undefined ? { lastEventId: cursor } : {}), onEventId: (c) => { cursor = c; } })) {
						yield e as ThreadEvent | ResyncSignal;
					}
				} catch (e) {
					if (opts.signal?.aborted) return;
					// A refusal (4xx) is the caller's to show; a dropped connection reopens.
					if (typeof (e as { status?: unknown })?.status === "number" && (e as { status: number }).status < 500) throw e;
				}
				await sleep(delay, opts.signal);
			}
		},
	};
}
