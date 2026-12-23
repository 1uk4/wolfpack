/** Seam: src/systems/thread/model/drafts (createDrafts): per-thread drafts in one hub pref, capped at 32 KB, debounced, flushed, survives a throwing pref. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createDrafts } from "./drafts.ts";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
function port(initial: unknown = null) {
  const p = {
    value: initial as unknown,
    writes: 0,
    failRead: false,
    failWrite: false,
    read: async () => {
      if (p.failRead) throw new Error("offline");
      return p.value;
    },
    write: async (v: unknown) => {
      if (p.failWrite) throw new Error("offline");
      p.writes++;
      p.value = v;
    },
  };
  return p;
}

describe("drafts", () => {
  it("writes after the debounce, not before, and restores through a fresh store", async () => {
    const p = port();
    const d = createDrafts(p, { debounceMs: 40 });
    d.set("howler/f1", "half a thought");
    assert.equal(p.writes, 0);
    await wait(120);
    assert.equal(p.writes, 1);
    assert.equal(await createDrafts(p).load("howler/f1"), "half a thought");
  });

  it("flushes pending text at once on flush (unmount) before the debounce fires", async () => {
    const p = port();
    const d = createDrafts(p, { debounceMs: 10_000 });
    d.set("a/1", "kept");
    await d.flush();
    assert.equal(await createDrafts(p).load("a/1"), "kept");
  });

  it("keeps separate drafts per thread and removes the key when emptied", async () => {
    const p = port();
    const d = createDrafts(p, { debounceMs: 1 });
    d.set("a/1", "one");
    d.set("a/2", "two");
    await d.flush();
    d.set("a/1", "");
    await d.flush();
    assert.equal(await d.load("a/1"), "");
    assert.equal(await d.load("a/2"), "two");
    assert.equal("a/1" in (p.value as object), false);
  });

  it("evicts the oldest drafts when the pref passes 32 KB, keeping the newest", async () => {
    let t = 0;
    const p = port();
    const d = createDrafts(p, { debounceMs: 1, now: () => ++t });
    const big = "x".repeat(12 * 1024);
    for (const k of ["a/1", "a/2", "a/3", "a/4"]) {
      d.set(k, big);
      await d.flush();
    }
    assert.ok(JSON.stringify(p.value).length <= 32 * 1024);
    assert.equal(await d.load("a/1"), "");
    assert.equal(await d.load("a/4"), big);
  });

  it("survives a pref that throws on read and on write", async () => {
    const p = port();
    p.failRead = true;
    p.failWrite = true;
    const d = createDrafts(p, { debounceMs: 1 });
    assert.equal(await d.load("a/1"), "");
    d.set("a/1", "typed");
    await assert.doesNotReject(d.flush());
  });
});
