import type { AnyThreadSummary, ThreadDetail, ThreadEvent } from "@wolfpack/protocol";

/** What a watch yields besides ThreadEvents: the server lost the cursor, so the reader refetches the thread. */
export interface ResyncSignal {
	type: "resync";
}

export interface WatchOptions {
	/** The opaque `<boot>:<seq>` id of the last frame seen. The only resume state the console sends. */
	cursor?: string;
	signal?: AbortSignal;
}

export interface ThreadFocus {
	workspace: string | null;
	itemId: string | null;
}

/** The read side of a thread, whichever source serves it. */
export interface ThreadApi {
	listThreads(wolf?: string): Promise<AnyThreadSummary[]>;
	getThread(id: string, opts?: { limit?: number }): Promise<ThreadDetail>;
	watchThread(id: string, opts?: WatchOptions): AsyncIterable<ThreadEvent | ResyncSignal>;
	getThreadFocus(id: string): Promise<ThreadFocus>;
}

export type ThreadSource = "sdk" | "api";
