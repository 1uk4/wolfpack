import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createWorkspaceStore, type StoreSet } from "./events-store.ts";

const set = (id: string, version: number): StoreSet => ({ id, threadId: "t1", version, files: [] }) as unknown as StoreSet;

function harness() {
  const calls: string[] = [];
  const versions: Record<string, number> = { s1: 1, s2: 1 };
  const store = createWorkspaceStore({
    fetchSet: async (id) => {
      calls.push(`set:${id}`);
      return set(id, versions[id] ?? 1);
    },
    fetchAll: async () => {
      calls.push("all");
      return Object.keys(versions).map((id) => set(id, versions[id]!));
    },
  });
  return { store, calls, versions };
}

describe("workspace events store", () => {
  it("a change event refetches that set only", async () => {
    const h = harness();
    await h.store.handle({ type: "hello", boot: "b", sets: [] });
    h.calls.length = 0;
    h.versions.s2 = 2;
    await h.store.handle({ type: "workspace.change", setId: "s2", threadId: "t1", paths: ["a"], truncated: false, version: 2, at: "x" });
    assert.deepEqual(h.calls, ["set:s2"]);
    assert.equal(h.store.get().sets.s2!.version, 2);
  });
  it("a resync refetches everything", async () => {
    const h = harness();
    await h.store.handle({ type: "resync" });
    assert.deepEqual(h.calls, ["all"]);
    assert.deepEqual(Object.keys(h.store.get().sets).sort(), ["s1", "s2"]);
  });
  it("hello refetches only sets whose version differs from what is held", async () => {
    const h = harness();
    await h.store.handle({ type: "resync" });
    h.calls.length = 0;
    await h.store.handle({
      type: "hello",
      boot: "b",
      sets: [
        { setId: "s1", version: 1 },
        { setId: "s2", version: 5 },
      ],
    });
    assert.deepEqual(h.calls, ["set:s2"]);
  });
  it("ignores a stale change event whose version is not newer", async () => {
    const h = harness();
    await h.store.handle({ type: "resync" });
    h.calls.length = 0;
    await h.store.handle({ type: "workspace.change", setId: "s1", threadId: "t1", paths: [], truncated: false, version: 1, at: "x" });
    assert.deepEqual(h.calls, []);
  });
  it("a branches event bumps the tree stamp", async () => {
    const h = harness();
    await h.store.handle({ type: "workspace.branches", root: "/r", at: "x" });
    assert.equal(h.store.get().treeStamp, 1);
  });
});
