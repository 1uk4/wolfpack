// REMOVABLE IN F17c: the read-only adapter for the old console's /api thread routes, behind the hub pref `console.thread-source` = "api".
// It is the only file of the thread system that may name /api/. It reads; it never writes.
import type { AnyThreadSummary, ThreadDetail, ThreadEvent } from "@wolfpack/protocol";
import { backoffMs, sleep as realSleep } from "./sleep";
import type { ResyncSignal, ThreadApi, ThreadFocus, WatchOptions } from "./types";

const enc = encodeURIComponent;
const query = (o?: { limit?: number; before?: string }): string => {
	const q = [o?.limit ? `limit=${o.limit}` : "", o?.before ? `before=${enc(o.before)}` : ""].filter(Boolean).join("&");
	return q ? `?${q}` : "";
};
const readOnly = (): Promise<never> => Promise.reject(new Error("The /api source is read-only: sending needs the SDK source."));

async function readJson<T>(res: Response): Promise<T> {
	if (!res.ok) throw Object.assign(new Error(`thread request failed (${res.status})`), { status: res.status });
	return (await res.json()) as T;
}

export function createApiThreadApi(fetchFn: typeof fetch = (...a) => fetch(...a), reopenDelayMs = 1000, sleep: (ms: number, signal?: AbortSignal) => Promise<void> = realSleep): ThreadApi {
	return {
		snapshotFirst: false,
		diagramUrl: (threadId, diagramId) => `/api/threads/${encodeURIComponent(threadId)}/diagrams/${encodeURIComponent(diagramId)}`,
		async listThreads(wolf) {
			if (!wolf) throw new Error("the /api source lists one wolf's threads: pass ?wolf=<name>");
			const body = await readJson<{ threads?: AnyThreadSummary[] } | AnyThreadSummary[]>(await fetchFn(`/api/threads?wolf=${enc(wolf)}`));
			return Array.isArray(body) ? body : (body.threads ?? []);
		},
		async getThread(id, opts) {
			return readJson<ThreadDetail>(await fetchFn(`/api/threads/${enc(id)}${query(opts)}`));
		},
		submit: readOnly,
		abort: readOnly,
		answerCard: readOnly,
		skipCard: readOnly,
		// The old console has no focus route: nothing is focused.
		getThreadFocus: async (): Promise<ThreadFocus> => ({ workspace: null, itemId: null }),
		/** The frames of the old stream route. A drop or clean close reopens from the last id with backoff; 8 empty tries in a row give up. */
		async *watchThread(id, opts: WatchOptions = {}): AsyncGenerator<ThreadEvent | ResyncSignal> {
			let cursor = opts.cursor;
			let failures = 0;
			while (!opts.signal?.aborted) {
				let frames = 0;
				try {
					const res = await fetchFn(`/api/threads/${enc(id)}/stream`, { headers: { Accept: "text/event-stream", ...(cursor !== undefined ? { "Last-Event-ID": cursor } : {}) }, ...(opts.signal ? { signal: opts.signal } : {}) });
					if (!res.ok || !res.body) throw Object.assign(new Error(`stream refused (${res.status})`), { status: res.status });
					opts.onState?.("live");
					const reader = res.body.getReader();
					const dec = new TextDecoder();
					let buf = "";
					for (;;) {
						const { done, value } = await reader.read();
						if (done) break;
						buf += dec.decode(value, { stream: true });
						let i: number;
						while ((i = buf.indexOf("\n\n")) >= 0) {
							const block = buf.slice(0, i);
							buf = buf.slice(i + 2);
							let data = "";
							for (const line of block.split("\n")) {
								if (line.startsWith("id:")) cursor = line.slice(3).trim();
								else if (line.startsWith("data:")) data += line.slice(5).trim();
							}
							if (data === "" || data === "[DONE]") continue;
							let frame: ThreadEvent | ResyncSignal;
							try { frame = JSON.parse(data) as ThreadEvent | ResyncSignal; } catch { continue; /* not a frame */ }
							frames++;
							yield frame;
						}
					}
					failures = frames > 0 ? 0 : failures + 1;
				} catch (e) {
					if (opts.signal?.aborted) return;
					const st = (e as { status?: unknown })?.status;
					if ((typeof st === "number" && st < 500) || ++failures > 8) throw e;
				}
				if (opts.signal?.aborted) return;
				opts.onState?.("reconnecting");
				await sleep(backoffMs(Math.max(0, failures - 1), reopenDelayMs), opts.signal);
			}
		},
	};
}
