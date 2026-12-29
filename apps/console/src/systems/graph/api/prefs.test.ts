import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createGraphPrefs, createPositionsCell, mergeCameraPref, mergeRenderSettings, type PositionsApi, type PrefsLike } from "./prefs.ts";
import { DEFAULT_RENDER_SETTINGS } from "../model/render-settings.ts";

/** An in-memory hub prefs: `reads` can be made to fail, and every write is recorded. */
function fakePrefs(initial: Record<string, unknown> = {}) {
  const data = new Map(Object.entries(initial));
  const writes: Array<[string, unknown]> = [];
  let failReads = 0;
  let release: (() => void) | null = null;
  let gate: Promise<void> | null = null;
  const prefs: PrefsLike = {
    async read<T>(key: string) {
      if (gate) await gate;
      if (failReads > 0) {
        failReads--;
        throw new TypeError("offline");
      }
      return { value: (data.get(key) ?? null) as T | null };
    },
    async write(key, value) {
      writes.push([key, value]);
      data.set(key, value);
    },
  };
  return {
    prefs,
    writes,
    data,
    failNextReads: (n: number) => {
      failReads = n;
    },
    holdReads: () => {
      gate = new Promise<void>((r) => {
        release = r;
      });
    },
    releaseReads: () => {
      release?.();
      gate = null;
    },
  };
}

describe("graph prefs", () => {
  it("a depArrows toggle keeps the stored live settings and keys this build does not know", async () => {
    const f = fakePrefs({ "console.render-settings": { sizeUnits: "world", depArrows: true, live: { intensity: 4, trailSec: 90 }, futureKey: 7 } });
    const g = createGraphPrefs(f.prefs);
    assert.equal(await g.changeRenderSettings((cur) => ({ ...cur, depArrows: false })), true);
    const out = f.data.get("console.render-settings") as Record<string, unknown> & { live: Record<string, unknown> };
    assert.equal(out.depArrows, false);
    assert.equal(out.futureKey, 7);
    assert.equal(out.live.intensity, 4);
    assert.equal(out.live.trailSec, 90);
  });

  it("mergeRenderSettings lays the new values over the stored ones, field by field in live", () => {
    const out = mergeRenderSettings(
      { live: { intensity: 4, enabled: true }, extra: 1 },
      { ...DEFAULT_RENDER_SETTINGS, live: { ...DEFAULT_RENDER_SETTINGS.live, enabled: false } },
    );
    assert.equal((out.live as Record<string, unknown>).enabled, false);
    assert.equal((out.live as Record<string, unknown>).intensity, DEFAULT_RENDER_SETTINGS.live.intensity);
    assert.equal(out.extra, 1);
  });

  /** An in-memory /v1/graph/positions: counts GETs, records each PUT body, can fail reads. */
  function fakeRoute(initial: Record<string, { x: number; y: number }> = {}) {
    const data = { ...initial };
    const puts: Array<Record<string, { x: number; y: number }>> = [];
    let gets = 0;
    let failReads = 0;
    let failPuts = 0;
    const api: PositionsApi = {
      async positions() {
        gets++;
        if (failReads > 0) {
          failReads--;
          throw new TypeError("offline");
        }
        return { positions: { ...data } };
      },
      async putPositions({ body }) {
        if (failPuts > 0) {
          failPuts--;
          throw new TypeError("offline");
        }
        puts.push(body.positions);
        Object.assign(data, body.positions);
        return { stored: Object.keys(data).length };
      },
    };
    return {
      api,
      data,
      puts,
      gets: () => gets,
      failNextReads: (n: number) => {
        failReads = n;
      },
      failNextPuts: (n: number) => {
        failPuts = n;
      },
    };
  }

  it("loads positions once however often the page asks, and a commit sends only its batch, rounded and untrimmed", async () => {
    const route = fakeRoute({ "ent:old": { x: 1, y: 2 } });
    const g = createGraphPrefs(fakePrefs().prefs, route.api);
    await g.loadPositions();
    await g.loadPositions();
    const many: Record<string, { x: number; y: number }> = {};
    for (let i = 0; i < 3000; i++) many[`ent:node-${i}`] = { x: i + 0.4, y: -i };
    assert.equal(await g.commitPositions(many), true);
    assert.equal(route.gets(), 1);
    assert.equal(route.puts.length, 1);
    assert.equal(Object.keys(route.data).length, 3001);
    assert.deepEqual(route.data["ent:node-2999"], { x: 2999, y: -2999 });
    assert.equal(Object.keys((await g.loadPositions()).positions).length, 3001);
  });

  it("never sends a runaway position and discards one already stored", async () => {
    const route = fakeRoute({ "home:alpha": { x: -667450, y: 858122 }, "ent:a": { x: 1, y: 2 } });
    const g = createGraphPrefs(fakePrefs().prefs, route.api);
    assert.deepEqual(Object.keys((await g.loadPositions()).positions), ["ent:a"]);
    await g.commitPositions({ "home:beta": { x: 8e5, y: 0 }, "ent:b": { x: 3, y: 4 } });
    assert.deepEqual(route.puts[0], { "ent:b": { x: 3, y: 4 } });
  });

  it("takes the old pref positions over once when the route is empty, and writes them to the route", async () => {
    const route = fakeRoute();
    const f = fakePrefs({ "console.graph-positions": { positions: { "ent:a": { x: 1, y: 2 } }, camera: { k: 2, x: 3, y: 4 } } });
    const g = createGraphPrefs(f.prefs, route.api);
    assert.deepEqual(await g.loadPositions(), { positions: { "ent:a": { x: 1, y: 2 } }, camera: { k: 2, x: 3, y: 4 } });
    assert.deepEqual(route.data, { "ent:a": { x: 1, y: 2 } });
  });

  it("a failed migration PUT keeps the old positions in memory and the next commit sends them with its batch", async () => {
    const route = fakeRoute();
    route.failNextPuts(1);
    const f = fakePrefs({ "console.graph-positions": { positions: { "ent:a": { x: 1, y: 2 } } } });
    const g = createGraphPrefs(f.prefs, route.api);
    assert.deepEqual((await g.loadPositions()).positions, { "ent:a": { x: 1, y: 2 } });
    assert.deepEqual(route.data, {});
    assert.equal(await g.commitPositions({ "ent:b": { x: 5, y: 5 } }), true);
    assert.deepEqual(route.data, { "ent:a": { x: 1, y: 2 }, "ent:b": { x: 5, y: 5 } });
  });

  it("a failed legacy read is retried on the next load instead of reading as nothing to migrate", async () => {
    const route = fakeRoute();
    let reads = 0;
    const legacy = {
      async load() {
        if (++reads === 1) throw new TypeError("offline");
        return { positions: { "ent:a": { x: 1, y: 2 } } };
      },
      async update() {
        return true;
      },
    };
    const cell = createPositionsCell(route.api, legacy);
    await assert.rejects(cell.load(), { name: "TypeError", message: "offline" });
    assert.deepEqual(await cell.load(), { "ent:a": { x: 1, y: 2 } });
    assert.deepEqual(route.data, { "ent:a": { x: 1, y: 2 } });
  });

  it("a pref holding only a camera has nothing to migrate: no PUT, empty positions, camera kept", async () => {
    const route = fakeRoute();
    const f = fakePrefs({ "console.graph-positions": { camera: { k: 2, x: 3, y: 4 } } });
    const g = createGraphPrefs(f.prefs, route.api);
    assert.deepEqual(await g.loadPositions(), { positions: {}, camera: { k: 2, x: 3, y: 4 } });
    assert.equal(route.puts.length, 0);
  });

  it("a failed read writes nothing; the next commit reads again and merges", async () => {
    const route = fakeRoute({ "ent:old": { x: 1, y: 2 } });
    route.failNextReads(1);
    const g = createGraphPrefs(fakePrefs().prefs, route.api);
    assert.equal(await g.commitPositions({ "ent:a": { x: 0, y: 0 } }), false);
    assert.equal(route.puts.length, 0);
    assert.equal(await g.commitPositions({ "ent:b": { x: 5, y: 5 } }), true);
    assert.deepEqual(Object.keys(route.data).sort(), ["ent:b", "ent:old"]);
  });

  it("a camera commit keeps whatever else the pref holds", () => {
    assert.deepEqual(mergeCameraPref({ positions: { "ent:a": { x: 1, y: 1 } }, camera: null }, { k: 1, x: 2, y: 3 }), {
      positions: { "ent:a": { x: 1, y: 1 } },
      camera: { k: 1, x: 2, y: 3 },
    });
  });
});
