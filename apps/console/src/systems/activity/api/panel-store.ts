// The Activity panel's remembered state: open or closed, the tab, the "seen up to" mark behind the toolbar badge. One small external store
// shared by the toolbar button and the panel. Per device, in localStorage, under the keys the graph used (`wolfpack.graph.activity.*`,
// `wolfpack.graph.activityFeed.*`): the hub's pref keys are lowercase only and the state is about this screen, not the person.
import { SEEN_KEY, loadSeenUpTo, saveSeenUpTo, unseenCount } from "../../../shared/activity-feed/activity-panel";
import { resolveTab, type ActivityTab } from "../../../shared/activity-feed/memory-tab";

export const OPEN_KEY = "wolfpack.graph.activityFeed.open";
export const TAB_KEY = "wolfpack.graph.activityFeed.tab";
/** The earlier collapsed flag: "1" collapsed, "0" open. Read as a fallback, never written. */
export const COLLAPSED_KEY = "wolfpack.graph.activityFeed.collapsed";

export interface StorageLike {
	getItem(k: string): string | null;
	setItem(k: string, v: string): void;
}

export interface PanelState {
	open: boolean;
	unseen: number;
	/** False until the remembered state was read after mount (server render and first paint show nothing). */
	ready: boolean;
	/** The saved tab, resolved against the Memory switch by `resolveTab`. */
	tab: string | null;
}

export interface PanelStore {
	get(): PanelState;
	subscribe(fn: () => void): () => void;
	/** Reads the remembered state; the panel is open by default on a wide screen and closed on a phone. A first visit counts everything in the feed as seen. */
	init(): void;
	toggle(open?: boolean): void;
	setTab(tab: ActivityTab): void;
	/** The feed changed (or the panel opened or closed): while open the seen mark follows the newest line, closed the badge counts lines after it. */
	sync(times: readonly number[]): void;
}

export function createPanelStore(storage: StorageLike | null, isPhone: () => boolean, now: () => number = Date.now): PanelStore {
	let state: PanelState = { open: false, unseen: 0, ready: false, tab: null };
	let seenUpTo = 0;
	const subs = new Set<() => void>();
	const patch = (p: Partial<PanelState>) => {
		const next = { ...state, ...p };
		if (next.open === state.open && next.unseen === state.unseen && next.ready === state.ready && next.tab === state.tab) return;
		state = next;
		for (const s of [...subs]) s();
	};
	const read = (k: string): string | null => { try { return storage?.getItem(k) ?? null; } catch { return null; } };
	const write = (k: string, v: string) => { try { storage?.setItem(k, v); } catch { /* storage blocked: the state lasts for this page only */ } };
	const initialOpen = (): boolean => {
		const v = read(OPEN_KEY);
		if (v === "1") return true;
		if (v === "0") return false;
		const old = read(COLLAPSED_KEY);
		if (old === "1") return false;
		if (old === "0") return true;
		return !isPhone();
	};
	return {
		get: () => state,
		subscribe(fn) { subs.add(fn); return () => { subs.delete(fn); }; },
		init() {
			if (read(SEEN_KEY) === null) saveSeenUpTo(storage, now()); // first visit: what is already in the feed counts as seen
			seenUpTo = loadSeenUpTo(storage);
			patch({ open: initialOpen(), tab: read(TAB_KEY), ready: true });
		},
		toggle(open) {
			const o = open ?? !state.open;
			write(OPEN_KEY, o ? "1" : "0");
			patch({ open: o, ...(o ? { unseen: 0 } : {}) });
		},
		setTab(tab) {
			write(TAB_KEY, tab);
			patch({ tab });
		},
		sync(times) {
			if (!state.ready) return;
			if (state.open) {
				const newest = times.reduce((m, t) => Math.max(m, t), seenUpTo);
				if (newest > seenUpTo) { seenUpTo = newest; saveSeenUpTo(storage, newest); }
				patch({ unseen: 0 });
			} else patch({ unseen: unseenCount(times.map((at) => ({ at })), seenUpTo) });
		},
	};
}

/** The tab to show: the saved one, or All; Memory only while the graph's Memory switch is on. */
export const tabOf = (state: PanelState, memoryOn: boolean): ActivityTab => resolveTab(state.tab, memoryOn);

const browserStorage = (): StorageLike | null => {
	try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
};
const phone = (): boolean =>
	typeof window !== "undefined" && ((typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches) || window.innerWidth < 700);

let shared: PanelStore | null = null;
/** The one store of this page (created on first use, in the browser). */
export function panelStore(): PanelStore {
	return (shared ??= createPanelStore(browserStorage(), phone));
}
