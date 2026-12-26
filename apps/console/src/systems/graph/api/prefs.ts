// The graph's three prefs keys, read and written through client.prefs (decision 0093). Replaces the old /api stores.
// Groups are replaced whole on purpose: sanitizeGroups is the schema (ids, names, colours, one group per domain), and a merge by key could
// bring back a group another tab just deleted. Render settings and positions merge (unknown keys and other ids survive).
// Positions are the exception: they live on /v1/graph/positions (no cap), the camera stays here.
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
      (r) => {
        stored = r.value;
        loaded = true;
        reading = null;
      },
      (e: unknown) => {
        reading = null;
        throw e;
      },
    );
    return reading;
  };
  return {
    async load() {
      await ensure();
      return stored;
    },
    update(fn) {
      const run = async (): Promise<boolean> => {
        try {
          await ensure();
        } catch {
          return false;
        }
        const next = fn(stored);
        try {
          await prefs.write(key, next);
        } catch {
          return false;
        }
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
  if (isObject(base.live) || isObject(next.live))
    out.live = { ...(isObject(base.live) ? base.live : {}), ...(next.live as unknown as Record<string, unknown>) };
  return out;
}

/** The positions pref: `{ positions, camera? }`. A plain position map (the old file) reads as the positions. */
export interface PositionsPref {
  positions: PositionMap;
  camera: Camera | null;
}

export function readPositionsPref(stored: unknown): PositionsPref {
  return { positions: sanitizePositions(stored), camera: isObject(stored) ? parseCamera(stored.camera) : null };
}

const round = (n: number) => Math.round(n);

/** The camera written onto the stored pref: whatever else the key holds (the old positions, until they are migrated) is left alone. */
export function mergeCameraPref(stored: unknown, camera: Camera): Record<string, unknown> {
  return { ...(isObject(stored) ? stored : {}), camera };
}

/** The slice of `client.api.graph` this module uses: positions live on their own hub route, with no size cap. */
export interface PositionsApi {
  positions(): Promise<{ positions: Record<string, { x: number; y: number }> }>;
  putPositions(req: { body: { positions: PositionMap } }): Promise<unknown>;
}

export interface PositionsCell {
  /** The stored map, fetched once and kept; rejects when the hub could not be read (the next call tries again). */
  load(): Promise<PositionMap>;
  /** Waits for the load, merges the batch and sends just the batch. False when nothing could be read or sent. Writes run in order. */
  commit(batch: PositionMap): Promise<boolean>;
}

/** Positions on /v1/graph/positions. An empty route with positions in the old pref (capped at 30 KB) takes those over once and writes them to the route. */
export function createPositionsCell(api: PositionsApi, legacy: PrefCell): PositionsCell {
  let loaded: PositionMap | null = null;
  /** Old-pref positions the route has not accepted yet: the next commit sends them again with its batch, so they are never lost. */
  let unsent: PositionMap | null = null;
  let reading: Promise<PositionMap> | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  const ensure = (): Promise<PositionMap> => {
    if (loaded) return Promise.resolve(loaded);
    reading ??= (async () => {
      let positions = sanitizePositions((await api.positions()).positions);
      if (Object.keys(positions).length === 0) {
        // A failed legacy read is not "nothing to migrate": it rejects, and the next ensure tries again.
        const old = readPositionsPref(await legacy.load()).positions;
        if (Object.keys(old).length > 0) {
          positions = old;
          try {
            await api.putPositions({ body: { positions: old } });
          } catch {
            unsent = old;
          }
        }
      }
      loaded = positions;
      return positions;
    })().finally(() => {
      reading = null;
    });
    return reading;
  };
  return {
    load: ensure,
    commit(batch) {
      const incoming: PositionMap = {};
      for (const [id, p] of Object.entries(sanitizePositions(batch))) incoming[id] = { x: round(p.x), y: round(p.y) };
      const run = async (): Promise<boolean> => {
        let cur: PositionMap;
        try {
          cur = await ensure();
        } catch {
          return false;
        }
        const send = unsent ? { ...unsent, ...incoming } : incoming;
        try {
          await api.putPositions({ body: { positions: send } });
        } catch {
          return false;
        }
        unsent = null;
        loaded = mergePositions(cur, incoming);
        return true;
      };
      const p = queue.then(run, run);
      queue = p;
      return p;
    },
  };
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

export function createGraphPrefs(prefs: PrefsLike, positionsApi?: PositionsApi): GraphPrefs {
  const render = createPrefCell(prefs, PREF_KEYS.renderSettings);
  const pos = createPrefCell(prefs, PREF_KEYS.graphPositions);
  const groups = createPrefCell(prefs, PREF_KEYS.graphGroups);
  const route = positionsApi ? createPositionsCell(positionsApi, pos) : null;
  return {
    loadRenderSettings: async () => sanitizeRenderSettings(await render.load()),
    changeRenderSettings: (fn) => render.update((stored) => mergeRenderSettings(stored, fn(sanitizeRenderSettings(stored)))),
    loadPositions: async () => {
      const stored = await pos.load();
      const camera = readPositionsPref(stored).camera;
      return { positions: route ? await route.load() : readPositionsPref(stored).positions, camera };
    },
    commitPositions: (positions) => (route ? route.commit(positions) : Promise.resolve(false)),
    commitCamera: (camera) => pos.update((stored) => mergeCameraPref(stored, camera)),
    loadGroups: async () => sanitizeGroups(await groups.load()),
    changeGroups: (fn) => groups.update((stored) => fn(sanitizeGroups(stored))),
  };
}

const shared = new WeakMap<object, GraphPrefs>();
/** The GraphPrefs of one owner (the runtime client), made once. */
export function sharedGraphPrefs(owner: object, prefs: PrefsLike, positionsApi: PositionsApi): GraphPrefs {
  let g = shared.get(owner);
  if (!g) {
    g = createGraphPrefs(prefs, positionsApi);
    shared.set(owner, g);
  }
  return g;
}
