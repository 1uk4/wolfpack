// One live session per (api, thread), shared by every view that shows the thread (a pane and the floating bar open the same stream).
// Ref-counted: the stream starts with the first holder and closes when the last one lets go. All per-consumer state (the composer's
// refusal callback) stays out of ThreadSession's shared state: see `ThreadSession.addRefusalHandler` and `SendInput.from`.
import { runThreadWatch, type ThreadApi } from "../api";
import { ThreadSession } from "./session";

export interface SessionLease {
	session: ThreadSession;
	/** Lets go of this hold. Idempotent. */
	release: () => void;
	/** The stream gave up and the reader asks again: restarts the load and the stream for every holder. */
	retry: () => void;
}

export class SessionEntry {
	readonly session: ThreadSession;
	private count = 0;
	private attempt = 0;
	private ctl: AbortController | null = null;

	constructor(
		private readonly api: ThreadApi,
		private readonly id: string,
		private readonly onEmpty: () => void,
		private readonly onUse: () => void,
		private readonly snapshotWaitMs?: number,
	) {
		this.session = new ThreadSession({ api, id });
	}

	private start(): void {
		this.session.setDisposed(false);
		if (this.attempt > 0) this.session.restart();
		const ctl = new AbortController();
		this.ctl = ctl;
		void runThreadWatch({
			api: this.api,
			id: this.id,
			signal: ctl.signal,
			...(this.snapshotWaitMs !== undefined ? { snapshotWaitMs: this.snapshotWaitMs } : {}),
			onDetail: this.session.applyDetail,
			onEvent: this.session.applyEvent,
			onState: this.session.setConnection,
			onError: this.session.fail,
		});
	}

	/** Takes one hold; the first one opens the stream. */
	acquire(): SessionLease {
		this.onUse();
		if (this.count++ === 0) this.start();
		let held = true;
		return {
			session: this.session,
			release: () => {
				if (!held) return;
				held = false;
				if (--this.count > 0) return;
				this.session.setDisposed(true);
				this.ctl?.abort();
				this.ctl = null;
				this.attempt = 0;
				this.onEmpty();
			},
			retry: () => {
				this.ctl?.abort();
				this.attempt += 1;
				this.start();
			},
		};
	}
}

const registry = new WeakMap<ThreadApi, Map<string, SessionEntry>>();

/** The entry of (api, id), created on first ask and not yet holding the stream: a view reads its session at render and acquires in an effect. */
export function sessionEntry(api: ThreadApi, id: string, snapshotWaitMs?: number): SessionEntry {
	let byId = registry.get(api);
	if (!byId) registry.set(api, (byId = new Map()));
	const map = byId;
	const held = map.get(id);
	if (held) return held;
	const entry: SessionEntry = new SessionEntry(
		api,
		id,
		() => {
			if (map.get(id) === entry) map.delete(id);
		},
		() => void map.set(id, entry),
		snapshotWaitMs,
	);
	map.set(id, entry);
	return entry;
}

/** Holds the shared session of thread `id`, opening its stream when nobody else holds it. Call `release` when the view goes. */
export function acquireSession(api: ThreadApi, id: string, snapshotWaitMs?: number): SessionLease {
	return sessionEntry(api, id, snapshotWaitMs).acquire();
}
