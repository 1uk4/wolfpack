/** Seam: thread service events table + query: a thread's children refresh on thread.child-updated for that thread and on stream resync, with no poll. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

const { startEventBridge } = await import("./event-bridge.ts");
const thread = await import("../../systems/thread/service.ts");

type Ev = { type: string; [k: string]: unknown };
function fakeHub() {
  const subs: { handler: (e: Ev) => void; onResync?: () => void }[] = [];
  return {
    subscribe: (_t: string, handler: (e: Ev) => void, opts?: { onResync?: () => void }) => {
      subs.push({ handler, ...(opts?.onResync ? { onResync: opts.onResync } : {}) });
      return () => undefined;
    },
    emit: (e: Ev) => subs.forEach((s) => s.handler(e)),
    resync: () => subs.forEach((s) => s.onResync?.()),
  };
}
const seeded = () => {
  const c = new QueryClient();
  c.setQueryData(thread.keys.children("t1"), []);
  c.setQueryData(thread.keys.children("t2"), []);
  return c;
};
const stale = (c: QueryClient) => ["t1", "t2"].filter((id) => c.getQueryState(thread.keys.children(id))?.isInvalidated);

describe("thread children refresh", () => {
  it("a child-updated event invalidates only that thread's children", () => {
    const c = seeded();
    const hub = fakeHub();
    startEventBridge(hub, c, [thread.events], { debounceMs: 0 });
    hub.emit({ type: "thread.child-updated", data: { threadId: "t1", childId: "c1", change: "spawned" } });
    assert.deepEqual(stale(c), ["t1"]);
  });

  it("a thread.changed event refreshes that thread's detail, children, git row and cost, and no other thread's", () => {
    const c = new QueryClient();
    for (const id of ["t1", "t2"])
      for (const k of [thread.keys.detail(id), thread.keys.children(id), thread.keys.git(id), thread.keys.cost(id)]) c.setQueryData(k, null);
    const hub = fakeHub();
    startEventBridge(hub, c, [thread.events], { debounceMs: 0 });
    hub.emit({ type: "thread.changed", data: { wolf: "w", threadId: "t1", kind: "turn" } });
    const hit = (id: string) =>
      [thread.keys.detail(id), thread.keys.children(id), thread.keys.git(id), thread.keys.cost(id)].map((k) => c.getQueryState(k)?.isInvalidated);
    assert.deepEqual(hit("t1"), [true, true, true, true]);
    assert.deepEqual(hit("t2"), [false, false, false, false]);
  });

  it("a thread.changed leaves the children of a thread whose listed children are all settled, and reads one with a running child", () => {
    const c = new QueryClient();
    c.setQueryData(thread.keys.children("t1"), [{ id: "c1", state: "done" }]);
    c.setQueryData(thread.keys.children("t2"), [{ id: "c2", state: "running" }]);
    const hub = fakeHub();
    startEventBridge(hub, c, [thread.events], { debounceMs: 0 });
    for (const id of ["t1", "t2"]) hub.emit({ type: "thread.changed", data: { wolf: "w", threadId: id, kind: "turn" } });
    assert.deepEqual(stale(c), ["t2"]);
  });

  it("a stream reconnect (resync) invalidates every thread's children", () => {
    const c = seeded();
    const hub = fakeHub();
    startEventBridge(hub, c, [thread.events], { debounceMs: 0 });
    hub.resync();
    assert.deepEqual(stale(c), ["t1", "t2"]);
  });

  it("a child-updated during a thread's first read starts a new read instead of keeping the older answer", async () => {
    const c = new QueryClient();
    const answers: ((id: string) => void)[] = [];
    const def = thread.queries.children(() => new Promise<never>((r) => answers.push((id) => r([{ id }] as never))), "t1");
    const view = new QueryObserver(c, def);
    const off = view.subscribe(() => {});
    const hub = fakeHub();
    startEventBridge(hub, c, [thread.events], { debounceMs: 0 });
    hub.emit({ type: "thread.child-updated", data: { threadId: "t1" } });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(answers.length, 2);
    answers[1]!("new");
    answers[0]!("old");
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(c.getQueryData(def.queryKey), [{ id: "new" }]);
    off();
    c.clear();
  });

  it("the children query reads through the given reader for that thread", async () => {
    const seen: string[] = [];
    const def = thread.queries.children(async (id) => {
      seen.push(id);
      return [{ id: "c1" }] as never;
    }, "t1");
    assert.deepEqual(def.queryKey, thread.keys.children("t1"));
    assert.deepEqual(await def.queryFn({ signal: new AbortController().signal }), [{ id: "c1" }]);
    assert.deepEqual(seen, ["t1"]);
  });
});

describe("thread work-record refresh", () => {
  it("work.changed and a work.items resync invalidate every cached work record by key prefix", () => {
    const c = new QueryClient();
    c.setQueryData(thread.keys.workRecord("w1"), null);
    c.setQueryData(thread.keys.workRecord("w2"), null);
    const hub = fakeHub();
    startEventBridge(hub, c, [thread.events], { debounceMs: 0 });
    const invalid = () => ["w1", "w2"].filter((id) => c.getQueryState(thread.keys.workRecord(id))?.isInvalidated);
    hub.emit({ type: "work.changed", itemId: "w1", event: "updated" });
    assert.deepEqual(invalid(), ["w1", "w2"]);
    c.setQueryData(thread.keys.workRecord("w1"), null);
    c.setQueryData(thread.keys.workRecord("w2"), null);
    hub.resync();
    assert.deepEqual(invalid(), ["w1", "w2"]);
  });

  it("the work events the hub sends (work.updated, work.stage-changed, work.record-appended) invalidate the work records", () => {
    for (const type of ["work.updated", "work.stage-changed", "work.record-appended"]) {
      const c = new QueryClient();
      c.setQueryData(thread.keys.workRecord("w1"), null);
      const hub = fakeHub();
      startEventBridge(hub, c, [thread.events], { debounceMs: 0 });
      hub.emit({ type, data: { itemId: "w1" } });
      assert.equal(c.getQueryState(thread.keys.workRecord("w1"))?.isInvalidated, true, type);
    }
  });
});
