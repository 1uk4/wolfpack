import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createDrafts, createSnapshotStore, memoryBackend, snapshotPrefsCache } from "./device-store.ts";

const clock = (start: string) => {
  let t = Date.parse(start);
  return {
    now: () => t,
    tick: (ms: number) => {
      t += ms;
    },
  };
};

describe("snapshot store", () => {
  it("returns what was put with the time it was stored", async () => {
    const c = clock("2026-12-03T10:00:00Z");
    const s = createSnapshotStore(memoryBackend(), { now: c.now });
    await s.put("work.list", { n: 3 });
    assert.deepEqual(await s.get("work.list"), { key: "work.list", value: { n: 3 }, asOf: "2026-12-03T10:00:00.000Z" });
    assert.equal(await s.get("missing"), undefined);
  });

  it("keeps a given asOf (the hub's confirmation time) instead of stamping now", async () => {
    const s = createSnapshotStore(memoryBackend());
    await s.put("k", 1, "2026-12-01T00:00:00.000Z");
    assert.equal((await s.get("k"))?.asOf, "2026-12-01T00:00:00.000Z");
  });

  it("drops an entry older than the lifetime setting", async () => {
    const c = clock("2026-12-03T10:00:00Z");
    const s = createSnapshotStore(memoryBackend(), { now: c.now, maxAgeMs: 1000 });
    await s.put("k", 1);
    c.tick(1001);
    assert.equal(await s.get("k"), undefined);
  });

  it("evicts the oldest entries past the size setting", async () => {
    const c = clock("2026-12-03T10:00:00Z");
    const s = createSnapshotStore(memoryBackend(), { now: c.now, maxEntries: 2 });
    await s.put("a", 1);
    c.tick(10);
    await s.put("b", 2);
    c.tick(10);
    await s.put("c", 3);
    assert.deepEqual([await s.get("a"), (await s.get("b"))?.value, (await s.get("c"))?.value], [undefined, 2, 3]);
  });

  it("never drops draft entries to make room", async () => {
    const c = clock("2026-12-03T10:00:00Z");
    const s = createSnapshotStore(memoryBackend(), { now: c.now, maxEntries: 1 });
    await createDrafts(s).set("alpha", "half a sentence");
    c.tick(10);
    await s.put("a", 1);
    c.tick(10);
    await s.put("b", 2);
    assert.equal(await createDrafts(s).get("alpha"), "half a sentence");
  });
});

describe("snapshotPrefsCache", () => {
  it("serves the prefs device cache from the snapshot store, keeping the hub's asOf", async () => {
    const s = createSnapshotStore(memoryBackend());
    const cache = snapshotPrefsCache(s);
    await cache.set("console.sidebar", { value: { open: true }, asOf: "2026-12-02T08:00:00.000Z" });
    assert.deepEqual(await cache.get("console.sidebar"), { value: { open: true }, asOf: "2026-12-02T08:00:00.000Z" });
    assert.equal(await cache.get("console.settings"), undefined);
  });
});

describe("drafts", () => {
  it("keeps, reads and clears a draft locally", async () => {
    const d = createDrafts(createSnapshotStore(memoryBackend()));
    await d.set("alpha", "hello");
    assert.equal(await d.get("alpha"), "hello");
    await d.clear("alpha");
    assert.equal(await d.get("alpha"), undefined);
  });
});
