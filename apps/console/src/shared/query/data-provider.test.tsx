import { mountView, tick, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { memoryKeyValue } = await import("./persist.ts");

afterEach(unmountView);

/** A storage that counts its writes and lets a test read what is stored. */
function counting() {
  const kv = memoryKeyValue();
  const o = {
    writes: 0,
    kv,
    set: async (k: string, v: unknown) => {
      o.writes++;
      await kv.set(k, v);
    },
    get: kv.get,
    delete: kv.delete,
  };
  return o;
}
const keep = (m: { queryClient: { fetchQuery: (o: never) => Promise<unknown> } }) =>
  m.queryClient.fetchQuery({ queryKey: ["work", "list", "alpha"], queryFn: async () => ["kept"], meta: { persist: true } } as never);

describe("DataProvider", () => {
  it("under StrictMode (effects run twice) saves exactly as often as a single mount: one saver, not two", async () => {
    const writesFor = async (strict: boolean) => {
      const s = counting();
      const m = await mountView(<span />, { hash: "#/", api: {}, storage: s as never, strict, settle: false });
      await keep(m);
      await tick(30, { settle: false });
      unmountView();
      return s.writes;
    };
    const single = await writesFor(false);
    assert.ok(single > 0);
    assert.equal(await writesFor(true), single);
  });

  it("drops the in-memory and stored cache when the pairing ends (unpair or a 401 repair)", async () => {
    const s = counting();
    const m = await mountView(<span />, { hash: "#/", api: {}, storage: s as never, settle: false });
    await keep(m);
    await tick(30, { settle: false });
    assert.notEqual(await s.kv.get("client"), undefined);
    await m.update({ identity: "test", paired: false });
    await tick(30, { settle: false });
    assert.equal(m.queryClient.getQueryData(["work", "list", "alpha"]), undefined);
    assert.equal(await s.kv.get("client"), undefined);
  });

  it("a new pairing on the same hub never reads the earlier pairing's data", async () => {
    const s = counting();
    const m = await mountView(<span />, { hash: "#/", api: {}, storage: s as never, settle: false });
    await keep(m);
    await tick(30, { settle: false });
    await m.update({ identity: "pairing-2", paired: true });
    await tick(30, { settle: false });
    assert.equal(m.queryClient.getQueryData(["work", "list", "alpha"]), undefined);
  });
});
