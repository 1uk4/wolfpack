/** Seam: the frame's thread lists against a stand-in for the threads API: a loop run's thread is never listed. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Api } from "../sdk";
import { queries } from "./frame-service.ts";

const items = [
  { id: "a/home", wolf: "a", kind: "home", title: "Home" },
  { id: "a/loop-work-x-r1", wolf: "a", kind: "loop", title: "Digest" },
  { id: "a/feature-y", wolf: "a", kind: "feature", title: "Y" },
];
const api = { threads: { list: async () => ({ items, next: null }) } } as unknown as Api;
const ids = (l: { id: string }[]) => l.map((t) => t.id);

describe("frame thread lists", () => {
  it("hide kind loop threads", async () => {
    const signal = new AbortController().signal;
    const ctx = { signal } as never;
    assert.deepEqual(ids(await queries.wolfThreads(api, "a").queryFn(ctx)), ["a/home", "a/feature-y"]);
    assert.deepEqual(ids(await queries.threads(api).queryFn(ctx)), ["a/home", "a/feature-y"]);
  });
});
