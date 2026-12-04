import type { AnyThreadSummary, AttachmentRef, SubmitAck, ThreadDetail, ThreadEvent, WhenBusy } from "@wolfpack/protocol";

/** What a watch yields besides ThreadEvents: the server lost the cursor, so the reader refetches the thread. */
export interface ResyncSignal {
	type: "resync";
}

/** Where a watch stands: `connecting` before the first frame, `live` while frames can arrive, `reconnecting` while it waits to reopen, `offline` when it gave up. */
export type WatchState = "connecting" | "live" | "reconnecting" | "offline";

export interface WatchOptions {
	/** The opaque `<boot>:<seq>` id of the last frame seen. The only resume state the console sends. */
	cursor?: string;
	signal?: AbortSignal;
	/** Called as the stream opens (`live`) and while it waits to reopen (`reconnecting`). */
	onState?(state: "live" | "reconnecting"): void;
}

export interface ThreadFocus {
	workspace: string | null;
	itemId: string | null;
}

/** The read side of a thread, whichever source serves it. */
export interface ThreadApi {
	/** True when the stream opens with a snapshot that builds the view (no detail read needed); false for the /api fallback. */
	snapshotFirst: boolean;
	listThreads(wolf?: string): Promise<AnyThreadSummary[]>;
	/** `before` is a cursor (the id of the oldest message already held): the page of `limit` messages before it. */
	getThread(id: string, opts?: { limit?: number; before?: string }): Promise<ThreadDetail>;
	/** Starts a turn, or (`whenBusy`) steers or queues into the running one. Rejects with the server's message. */
	submit(id: string, body: { input: string; whenBusy: WhenBusy; attachments?: AttachmentRef[] }): Promise<SubmitAck>;
	abort(id: string): Promise<void>;
	watchThread(id: string, opts?: WatchOptions): AsyncIterable<ThreadEvent | ResyncSignal>;
	getThreadFocus(id: string): Promise<ThreadFocus>;
}

export type ThreadSource = "sdk" | "api";
