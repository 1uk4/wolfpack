/** Seam: the frame's thread lists against a stand-in for the threads API: a loop run's thread is never listed. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Api } from "../sdk";
import { createSdkThreadApi } from "../../systems/thread/api/sdk.ts";
import { queries } from "./frame-service.ts";

const items = [
  { id: "a/home", wolf: "a", kind: "home", title: "Home" },
  { id: "a/loop-work-x-r1", wolf: "a", kind: "loop", title: "Digest" },
  { id: "a/feature-y", wolf: "a", kind: "feature", title: "Y" },
];
const api = {
  threads: { list: async () => ({ items, next: null }), get: async ({ path }: { path: { id: string } }) => items.find((t) => t.id === path.id) },
} as unknown as Api;
const ids = (l: { id: string }[]) => l.map((t) => t.id);

describe("frame thread lists", () => {
  it("hide kind loop threads", async () => {
    const signal = new AbortController().signal;
    const ctx = { signal } as never;
    assert.deepEqual(ids(await queries.wolfThreads(api, "a").queryFn(ctx)), ["a/home", "a/feature-y"]);
    assert.deepEqual(ids(await queries.threads(api).queryFn(ctx)), ["a/home", "a/feature-y"]);
  });

  it("still opens a loop thread by id, which the lists hide", async () => {
    const t = await createSdkThreadApi(api).getThread("a/loop-work-x-r1");
    assert.equal((t as { kind?: string }).kind, "loop");
  });
});

describe("frame thread list and wolves", () => {
  const ctx = { signal: new AbortController().signal } as never;
  it("asks for the failed helpers too", async () => {
    let asked: unknown;
    const list = async (a: { query: unknown }) => ((asked = a.query), { items: [], next: null });
    await queries.threads({ threads: { list } } as unknown as Api).queryFn(ctx);
    assert.deepEqual(asked, { failed: "1" });
  });

  it("lists the wolves when the presence call hangs", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const wolves = { list: async () => ({ items: [{ name: "a", machine: "m1", state: "offline" }] }) };
    const presence = { get: () => new Promise(() => {}) };
    let got: string[] | undefined;
    void queries
      .presence({ wolves, presence } as unknown as Api)
      .queryFn(ctx)
      .then((l) => (got = l.map((w) => w.name)));
    await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(5_000);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(got, ["a"]);
  });

  it("adds what presence knows of a wolf's machine, and still lists wolves when presence fails", async () => {
    const wolves = {
      list: async () => ({
        items: [
          { name: "a", machine: "m1", state: "offline" },
          { name: "b", machine: "m2", state: "online" },
        ],
      }),
    };
    const presence = {
      get: async () => ({
        machines: [
          {
            id: "m1",
            link: "offline",
            at: Date.parse("2027-01-01T10:00:00Z"),
            entries: [{ kind: "workerd", updateState: { state: "installing", lastCheck: "2027-01-01T09:59:00Z" } }],
          },
          { id: "m2", link: "online", at: Date.parse("2027-01-01T10:00:00Z"), entries: [] },
        ],
      }),
    };
    assert.deepEqual(await queries.presence({ wolves, presence } as unknown as Api).queryFn(ctx), [
      { name: "a", online: false, machine: "m1", lastSeenAt: "2027-01-01T10:00:00.000Z", update: { state: "installing", lastCheck: "2027-01-01T09:59:00Z" } },
      { name: "b", online: true, machine: "m2" },
    ]);
    const down = { get: async () => Promise.reject(new Error("hub")) };
    assert.deepEqual(
      (await queries.presence({ wolves, presence: down } as unknown as Api).queryFn(ctx)).map((w) => w.name),
      ["a", "b"],
    );
  });
});
