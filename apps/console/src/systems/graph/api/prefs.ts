// The graph's three prefs keys, read and written through client.prefs (decision 0093). Replaces the old /api stores.
// Groups are replaced whole on purpose: sanitizeGroups is the schema (ids, names, colours, one group per domain), and a merge by key could
// bring back a group another tab just deleted. Render settings and positions merge (unknown keys and other ids survive).
// Rules: a write merges onto the stored value and never replaces it; a write waits until the key has been read once; a key that could
// not be read is never written (an empty map must not overwrite what the hub still holds).
import { PREF_KEYS } from "../../../shared/prefs/keys";
import { mergePositions, sanitizePositions, parseCamera, type Camera, type PositionMap } from "../model/graph-persistence";
import { sanitizeRenderSettings, type GraphRenderSettings } from "../model/render-settings";
import { sanitizeGroups, type GraphGroups } from "../model/groups";

/** The slice of `client.prefs` this module uses. */
export interface PrefsLike {
	read<T = unknown>(key: string): Promise<{ value: T | null }>;
	write(key: string, value: unknown): Promise<void>;
}

/** The hub caps a key at 32 KB; leave room for the envelope. */
export const PREF_BUDGET_BYTES = 30_000;

export interface PrefCell {
	/** The stored value (null: nothing stored), read once and kept. Rejects when the hub could not be read; the next call tries again. */
	load(): Promise<unknown>;
	/** Waits for the first read, merges `fn(stored)` and writes it. False (nothing written) when the key could not be read or the write failed. Writes run one at a time, in order. */
	update(fn: (stored: unknown) => unknown): Promise<boolean>;
}

export function createPrefCell(prefs: PrefsLike, key: string): PrefCell {
	let loaded = false;
	let stored: unknown = null;
	let queue: Promise<unknown> = Promise.resolve();
	// One read in flight at a time, shared by every caller; a rejected read is dropped so the next call tries again.
	let reading: Promise<void> | null = null;
	const ensure = (): Promise<void> => {
		if (loaded) return Promise.resolve();
		reading ??= prefs.read(key).then(
			(r) => { stored = r.value; loaded = true; reading = null; },
			(e: unknown) => { reading = null; throw e; },
		);
		return reading;
	};
	return {
		async load() { await ensure(); return stored; },
		update(fn) {
			const run = async (): Promise<boolean> => {
				try { await ensure(); } catch { return false; }
				const next = fn(stored);
				try { await prefs.write(key, next); } catch { return false; }
				stored = next;
				return true;
			};
			const p = queue.then(run, run);
			queue = p;
			return p;
		},
	};
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Render settings: the stored object with the new values laid over it. Keys this build does not know, and the stored `live` fields the change leaves alone, survive. */
export function mergeRenderSettings(stored: unknown, next: GraphRenderSettings): Record<string, unknown> {
	const base = isObject(stored) ? stored : {};
	const out: Record<string, unknown> = { ...base, ...next };
	if (isObject(base.live) || isObject(next.live)) out.live = { ...(isObject(base.live) ? base.live : {}), ...(next.live as unknown as Record<string, unknown>) };
	return out;
}

/** The positions pref: `{ positions, camera? }`. A plain position map (the old file) reads as the positions. */
export interface PositionsPref { positions: PositionMap; camera: Camera | null }

export function readPositionsPref(stored: unknown): PositionsPref {
	return { positions: sanitizePositions(stored), camera: isObject(stored) ? parseCamera(stored.camera) : null };
}

const round = (n: number) => Math.round(n);

/** Fold a batch of committed positions and/or a camera into the stored pref. Stored ids the batch does not mention are kept; the oldest go first when the key would pass its budget. */
export function mergePositionsPref(stored: unknown, patch: { positions?: PositionMap; camera?: Camera | null }): PositionsPref {
	const cur = readPositionsPref(stored);
	const incoming: PositionMap = {};
	for (const [id, p] of Object.entries(sanitizePositions(patch.positions ?? {}))) incoming[id] = { x: round(p.x), y: round(p.y) };
	let positions = mergePositions(cur.positions, incoming);
	const camera = patch.camera === undefined ? cur.camera : patch.camera;
	const size = (p: PositionMap) => JSON.stringify({ positions: p, camera }).length;
	while (size(positions) > PREF_BUDGET_BYTES) {
		const ids = Object.keys(positions);
		if (ids.length === 0) break;
		positions = Object.fromEntries(ids.slice(Math.max(1, Math.ceil(ids.length / 20))).map((id) => [id, positions[id]!]));
	}
	return { positions, camera };
}

export interface GraphPrefs {
	loadRenderSettings(): Promise<GraphRenderSettings>;
	changeRenderSettings(fn: (cur: GraphRenderSettings) => GraphRenderSettings): Promise<boolean>;
	/** Stored positions and camera; rejects when the hub could not be read (the page then lays out fresh and writes nothing). */
	loadPositions(): Promise<PositionsPref>;
	commitPositions(positions: PositionMap): Promise<boolean>;
	commitCamera(camera: Camera): Promise<boolean>;
	loadGroups(): Promise<GraphGroups>;
	changeGroups(fn: (cur: GraphGroups) => GraphGroups): Promise<boolean>;
}

export function createGraphPrefs(prefs: PrefsLike): GraphPrefs {
	const render = createPrefCell(prefs, PREF_KEYS.renderSettings);
	const pos = createPrefCell(prefs, PREF_KEYS.graphPositions);
	const groups = createPrefCell(prefs, PREF_KEYS.graphGroups);
	return {
		loadRenderSettings: async () => sanitizeRenderSettings(await render.load()),
		changeRenderSettings: (fn) => render.update((stored) => mergeRenderSettings(stored, fn(sanitizeRenderSettings(stored)))),
		loadPositions: async () => readPositionsPref(await pos.load()),
		commitPositions: (positions) => pos.update((stored) => mergePositionsPref(stored, { positions })),
		commitCamera: (camera) => pos.update((stored) => mergePositionsPref(stored, { camera })),
		loadGroups: async () => sanitizeGroups(await groups.load()),
		changeGroups: (fn) => groups.update((stored) => fn(sanitizeGroups(stored))),
	};
}
