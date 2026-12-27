import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { idbBackend } from "./idb-backend.ts";

/** A minimal IndexedDB stand-in: one object store, every request answers on a later tick, and one read can be made to fail. */
function fakeFactory(opts: { failOpen?: boolean } = {}) {
  const data = new Map<string, unknown>();
  const ctl = { failNextGet: false };
  const request = (run: () => unknown) => {
    const r: { result?: unknown; error?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
    setTimeout(() => {
      try {
        r.result = run();
        r.onsuccess?.();
      } catch (e) {
        r.error = e;
        r.onerror?.();
      }
    }, 0);
    return r;
  };
  const store = {
    get: (k: string) =>
      request(() => {
        if (ctl.failNextGet) {
          ctl.failNextGet = false;
          throw new Error("read failed");
        }
        return data.get(k);
      }),
    put: (v: unknown, k: string) =>
      request(() => {
        data.set(k, v);
      }),
    delete: (k: string) =>
      request(() => {
        data.delete(k);
      }),
    getAllKeys: () => request(() => [...data.keys()]),
    getAll: () => request(() => [...data.values()]),
  };
  const db = { transaction: () => ({ objectStore: () => store }) };
  const factory = {
    open: () =>
      request(() => {
        if (opts.failOpen) throw new Error("no idb");
        return db;
      }),
  };
  return { factory: factory as unknown as IDBFactory, ctl };
}
const entry = { value: 1, asOf: "2026-12-03T00:00:00.000Z", storedAt: 1 };

describe("idbBackend", () => {
  it("falls back for one failing read only: the stored copy is served again on the next read", async () => {
    const { factory, ctl } = fakeFactory();
    const b = idbBackend(factory);
    await b.set("k", entry);
    ctl.failNextGet = true;
    assert.equal(await b.get("k"), undefined);
    assert.deepEqual(await b.get("k"), entry);
  });

  it("keeps everything in memory when the database cannot be opened", async () => {
    const b = idbBackend(fakeFactory({ failOpen: true }).factory);
    await b.set("k", entry);
    assert.deepEqual(await b.get("k"), entry);
  });
});
