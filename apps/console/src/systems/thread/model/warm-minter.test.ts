/** Seam: src/systems/thread/model/warm-minter: the cached speech-to-text token. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createWarmMinter } from "./warm-minter.ts";

function setup(ttlMs = 1000) {
  const calls = { n: 0 };
  let clock = 0;
  let next: () => Promise<string> = async () => `tok${++calls.n}`;
  const minter = createWarmMinter(
    () => next(),
    () => clock,
    ttlMs,
  );
  return {
    calls,
    minter,
    tick: (ms: number) => {
      clock += ms;
    },
    setNext: (f: () => Promise<string>) => {
      next = f;
    },
  };
}

describe("warm minter", () => {
  it("concurrent and repeat calls share one mint", async () => {
    const s = setup();
    const [a, b] = await Promise.all([s.minter.mint(), s.minter.mint()]);
    const c = await s.minter.mint();
    assert.deepEqual(
      [a, b, c],
      [
        { state: "ok", token: "tok1" },
        { state: "ok", token: "tok1" },
        { state: "ok", token: "tok1" },
      ],
    );
    assert.equal(s.calls.n, 1);
  });
  it("re-mints once the token is past its TTL", async () => {
    const s = setup(1000);
    await s.minter.mint();
    s.tick(999);
    assert.deepEqual(await s.minter.mint(), { state: "ok", token: "tok1" });
    s.tick(2);
    assert.deepEqual(await s.minter.mint(), { state: "ok", token: "tok2" });
  });
  it("a failed mint rejects, then the next call tries again", async () => {
    const s = setup();
    s.setNext(async () => {
      throw new Error("down");
    });
    await assert.rejects(s.minter.mint(), /down/);
    s.setNext(async () => "tok-ok");
    assert.deepEqual(await s.minter.mint(), { state: "ok", token: "tok-ok" });
  });
  it("a missing key is a state, not a throw, and is not cached", async () => {
    const s = setup();
    s.setNext(async () => {
      throw Object.assign(new Error("no key"), { code: "not_configured" });
    });
    assert.deepEqual(await s.minter.mint(), { state: "not_configured" });
    s.setNext(async () => "tok-after-key");
    assert.deepEqual(await s.minter.mint(), { state: "ok", token: "tok-after-key" });
  });
  it("refresh does not mint while a fresh token is cached", async () => {
    const s = setup(1000);
    await s.minter.mint();
    s.tick(500);
    s.minter.refresh();
    assert.equal(s.calls.n, 1);
    s.tick(600);
    s.minter.refresh();
    assert.equal(s.calls.n, 2);
  });
  it("refresh stops minting after not_configured until a mint is asked for", async () => {
    const s = setup();
    s.setNext(async () => {
      s.calls.n++;
      throw Object.assign(new Error("no key"), { code: "not_configured" });
    });
    assert.deepEqual(await s.minter.mint(), { state: "not_configured" });
    s.minter.refresh();
    s.minter.refresh();
    assert.equal(s.calls.n, 1);
    await s.minter.mint();
    assert.equal(s.calls.n, 2);
  });
  it("refresh warms the cache and swallows failure", async () => {
    const s = setup();
    s.minter.refresh();
    assert.deepEqual(await s.minter.mint(), { state: "ok", token: "tok1" });
    s.tick(5000);
    s.setNext(async () => {
      throw new Error("down");
    });
    s.minter.refresh();
    await new Promise((r) => setTimeout(r, 5));
    s.setNext(async () => "tok-fresh");
    assert.deepEqual(await s.minter.mint(), { state: "ok", token: "tok-fresh" });
  });
});
