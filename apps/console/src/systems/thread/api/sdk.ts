// The thread reads over the SDK's typed /v1 client (shared/sdk). Resumes with `cursor` only: the SDK client sends it as Last-Event-ID.
import type { V1Api } from "@wolfpack/client";
import type { ThreadEvent } from "@wolfpack/protocol";
import { backoffMs, sleep as realSleep } from "./sleep";
import type { CardAck, ResyncSignal, ThreadApi, WatchOptions } from "./types";

/** The slice of the V1 client this wrapper uses. */
export type SdkClient = Pick<V1Api, "threads"> & Partial<Pick<V1Api, "attachments">>;
// `attachments.bytes` exists on the real client; a test double that lacks it simply gets no readAttachment.

export interface SdkOptions {
	/** First delay before a cleanly closed stream is reopened; doubles while closes are empty, up to 30 s. */
	reopenDelayMs?: number;
	/** The wait between reopens (tests pass a recorder). */
	sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** Base64 of some bytes, in slices so a large image does not overflow the argument list. */
function toBase64(bytes: Uint8Array): string {
	let bin = "";
	for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(bin);
}

export function createSdkThreadApi(client: SdkClient, options: SdkOptions = {}): ThreadApi {
	const base = options.reopenDelayMs ?? 1000;
	const sleep = options.sleep ?? realSleep;
	return {
		snapshotFirst: true,
		listThreads: async (wolf) => (await client.threads.list(wolf ? { query: { wolf } } : undefined)).items,
		getThread: (id, opts) => client.threads.get({ path: { id }, ...(opts?.limit || opts?.before ? { query: { ...(opts.limit ? { limit: opts.limit } : {}), ...(opts.before ? { before: opts.before } : {}) } } : {}) }),
		submit: (id, body) => client.threads.submit({ path: { id }, body: { threadId: id, ...body } }),
		abort: async (id) => { await client.threads.abort({ path: { id } }); },
		answerCard: async (id, callId, answers) => ((await client.threads.answerCard({ path: { id, callId }, body: { answers } })) ?? {}) as CardAck,
		skipCard: async (id, callId) => ((await client.threads.skipCard({ path: { id, callId } })) ?? {}) as CardAck,
		getThreadFocus: (id) => client.threads.getFocus({ path: { id } }),
		...(client.attachments ? { uploadAttachment: async (file: File) => client.attachments!.upload({ body: { name: file.name, mime: file.type, dataBase64: toBase64(new Uint8Array(await file.arrayBuffer())) } }) } : {}),
		...(client.attachments && typeof client.attachments.bytes === "function" ? { readAttachment: (threadId: string, id: string) => client.attachments!.bytes({ path: { id: threadId, attachmentId: id } }) } : {}),
		/**
		 * Events of one thread. The SDK stream already reconnects with backoff on a drop and throws once it gives up: that failure is
		 * surfaced here, not retried. This wrapper only reopens from the cursor after a clean close ([DONE] at turn-end, or an idle close).
		 * No cursor on the first open: the server answers with a snapshot. A `resync` drops the cursor so the reopen gets one.
		 */
		async *watchThread(id, opts: WatchOptions = {}): AsyncGenerator<ThreadEvent | ResyncSignal> {
			let cursor = opts.cursor;
			let idle = 0;
			while (!opts.signal?.aborted) {
				let frames = 0;
				let lost = false;
				for await (const e of client.threads.stream({ path: { id } }, { ...(opts.signal ? { signal: opts.signal } : {}), ...(cursor !== undefined ? { lastEventId: cursor } : {}), onEventId: (c) => { cursor = c; } })) {
					if (frames++ === 0) opts.onState?.("live");
					if ((e as { type?: string }).type === "resync") { cursor = undefined; lost = true; break; }
					yield e as ThreadEvent;
				}
				if (opts.signal?.aborted) return;
				idle = frames > 0 || lost ? 0 : idle + 1;
				opts.onState?.("reconnecting");
				await sleep(backoffMs(Math.max(0, idle - 1), base), opts.signal);
			}
		},
	};
}
