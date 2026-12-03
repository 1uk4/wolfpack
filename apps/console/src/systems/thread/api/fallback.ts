// REMOVABLE IN F17c: the read-only adapter for the old console's /api thread routes, behind the hub pref `console.thread-source` = "api".
// It is the only file of the thread system that may name /api/. It reads; it never writes.
import type { AnyThreadSummary, ThreadDetail, ThreadEvent } from "@wolfpack/protocol";
import type { ResyncSignal, ThreadApi, ThreadFocus, WatchOptions } from "./types";

const enc = encodeURIComponent;

async function readJson<T>(res: Response): Promise<T> {
	if (!res.ok) throw Object.assign(new Error(`thread request failed (${res.status})`), { status: res.status });
	return (await res.json()) as T;
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
	new Promise((done) => {
		const t = setTimeout(done, ms);
		signal?.addEventListener("abort", () => { clearTimeout(t); done(); }, { once: true });
	});

export function createApiThreadApi(fetchFn: typeof fetch = (...a) => fetch(...a), reopenDelayMs = 1000): ThreadApi {
	return {
		async listThreads(wolf) {
			if (!wolf) throw new Error("the /api source lists one wolf's threads: pass ?wolf=<name>");
			const body = await readJson<{ threads?: AnyThreadSummary[] } | AnyThreadSummary[]>(await fetchFn(`/api/threads?wolf=${enc(wolf)}`));
			return Array.isArray(body) ? body : (body.threads ?? []);
		},
		async getThread(id, opts) {
			return readJson<ThreadDetail>(await fetchFn(`/api/threads/${enc(id)}${opts?.limit ? `?limit=${opts.limit}` : ""}`));
		},
		// The old console has no focus route: nothing is focused.
		getThreadFocus: async (): Promise<ThreadFocus> => ({ workspace: null, itemId: null }),
		async *watchThread(id, opts: WatchOptions = {}): AsyncGenerator<ThreadEvent | ResyncSignal> {
			let cursor = opts.cursor;
			while (!opts.signal?.aborted) {
				try {
					const res = await fetchFn(`/api/threads/${enc(id)}/stream`, { headers: { Accept: "text/event-stream", ...(cursor !== undefined ? { "Last-Event-ID": cursor } : {}) }, ...(opts.signal ? { signal: opts.signal } : {}) });
					if (!res.ok || !res.body) throw Object.assign(new Error(`stream refused (${res.status})`), { status: res.status });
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
							try { yield JSON.parse(data) as ThreadEvent | ResyncSignal; } catch { /* not a frame */ }
						}
					}
				} catch (e) {
					if (opts.signal?.aborted) return;
					const st = (e as { status?: unknown })?.status;
					if (typeof st === "number" && st < 500) throw e;
				}
				await sleep(reopenDelayMs, opts.signal);
			}
		},
	};
}
