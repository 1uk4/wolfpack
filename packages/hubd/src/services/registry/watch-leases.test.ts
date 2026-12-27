import { describe, expect, it } from "vitest";
import { createWatchLeases, WATCH_LEASE_MAX, WATCH_LEASE_PER_TOKEN_MAX } from "./watch-leases.js";

const make = () => {
  let t = 0;
  const calls: boolean[] = [];
  const l = createWatchLeases({ now: () => t, ttlMs: 100, onActive: (on) => calls.push(on) });
  return { l, calls, at: (n: number) => (t = n) };
};

describe("watch leases", () => {
  it("fires on at the first lease and off only when the last one expires or is released", () => {
    const { l, calls, at } = make();
    l.renew("a");
    l.renew("b");
    expect(calls).toEqual([true]);
    at(60);
    l.renew("b"); // b now lives to 160
    at(110);
    l.sweep(); // a expired, b alive
    expect(calls).toEqual([true]);
    expect(l.active()).toBe(true);
    l.release("b");
    expect(calls).toEqual([true, false]);
    l.release("b");
    expect(calls).toEqual([true, false]);
    l.renew("c");
    at(300);
    l.sweep();
    expect(calls).toEqual([true, false, true, false]);
  });

  it("refuses a new key past the cap but still renews an existing one", () => {
    const { l } = make();
    for (let i = 0; i < WATCH_LEASE_MAX; i++) expect(l.renew(`t${i}:k`)).toBe(true);
    expect(l.renew("x:extra")).toBe(false);
    expect(l.renew("t0:k")).toBe(true);
  });

  it("one token cannot use up the global table", () => {
    const { l } = make();
    for (let i = 0; i < WATCH_LEASE_PER_TOKEN_MAX; i++) expect(l.renew(`tok:${i}`)).toBe(true);
    expect(l.renew("tok:extra")).toBe(false);
    expect(l.renew("tok:0")).toBe(true);
    expect(l.renew("other:0")).toBe(true);
  });
});
