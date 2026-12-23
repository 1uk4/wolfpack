// The shared data layer's own behaviour (decision 0105): retries, offline mode, what the device cache keeps and drops, and the event bridge.
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { V1ClientError } from "@wolfpack/client";
import { QueryClient, onlineManager } from "@tanstack/react-query";

const { retryUnlessRefused, createQueryClient } = await import("./query-client.ts");
const { startPersist, memoryKeyValue, idbKeyValue, shouldPersist, PERSIST_MAX_AGE_MS } = await import("./persist.ts");
const { startEventBridge } = await import("./event-bridge.ts");
const work = await import("../../systems/work/service.ts");
const { SERVICE_EVENTS } = await import("./services.ts");

const err = (status: number) => new V1ClientError("server_error", "x", undefined, undefined, status);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hubA = { hubOrigin: "hub|https://a.example", identity: "pair-1", throttleMs: 0 };

describe("query client", () => {
  it("retries twice, never retries a refusal, but retries a timeout (408) and a rate limit (429)", () => {
    assert.equal(retryUnlessRefused(1, err(503)), true);
    assert.equal(retryUnlessRefused(2, err(503)), false);
    assert.equal(retryUnlessRefused(0, err(403)), false);
    assert.equal(retryUnlessRefused(0, err(404)), false);
    assert.equal(retryUnlessRefused(0, err(408)), true);
    assert.equal(retryUnlessRefused(0, err(429)), true);
  });

  it("still runs queries and writes when the browser says it is offline (a LAN or direct hub answers)", async () => {
    onlineManager.setOnline(false);
    try {
      const client = createQueryClient();
      const timeout = (what: string) =>
        sleep(300).then(() => {
          throw new Error(`${what} paused while offline`);
        });
      assert.equal(await Promise.race([client.fetchQuery({ queryKey: ["q"], queryFn: async () => "answer" }), timeout("query")]), "answer");
      const m = client.getMutationCache().build(client, { mutationFn: async () => "written" });
      assert.equal(await Promise.race([m.execute(undefined), timeout("mutation")]), "written");
    } finally {
      onlineManager.setOnline(true);
    }
  });
});

describe("device cache", () => {
  async function stored(kv = memoryKeyValue(), scope = hubA) {
    const client = new QueryClient();
    const p = startPersist(client, { ...scope, storage: kv });
    await p.ready;
    await client.fetchQuery({ queryKey: ["work", "list", "alpha"], queryFn: async () => ["kept"], meta: { persist: true } });
    await client.fetchQuery({ queryKey: ["work", "item", "x"], queryFn: async () => "private body" });
    p.stop();
    client.clear();
    return kv;
  }
  async function restoreInto(scope: typeof hubA, kv: ReturnType<typeof memoryKeyValue>): Promise<QueryClient> {
    const client = new QueryClient();
    await startPersist(client, { ...scope, storage: kv }).ready;
    return client;
  }

  it("restores a persisted answer for the same hub and pairing, and never stores an answer that did not opt in", async () => {
    const back = await restoreInto(hubA, await stored());
    assert.deepEqual(back.getQueryData(["work", "list", "alpha"]), ["kept"]);
    assert.equal(back.getQueryData(["work", "item", "x"]), undefined);
  });

  it("drops the stored cache for another hub or another pairing", async () => {
    const kv = await stored();
    assert.equal((await restoreInto({ ...hubA, hubOrigin: "hub|https://b.example" }, kv)).getQueryData(["work", "list", "alpha"]), undefined);
    const kv2 = await stored();
    assert.equal((await restoreInto({ ...hubA, identity: "pair-2" }, kv2)).getQueryData(["work", "list", "alpha"]), undefined);
  });

  it("keeps a restored answer in memory and on the device after the default 5 minutes", async () => {
    const kv = await stored();
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const client = new QueryClient();
      const p = startPersist(client, { ...hubA, storage: kv });
      await p.ready;
      mock.timers.tick(6 * 60_000);
      await Promise.resolve();
      assert.deepEqual(client.getQueryData(["work", "list", "alpha"]), ["kept"]);
      client.setQueryData(["work", "list", "beta"], ["more"]);
      mock.timers.tick(1); // the cache notifies on a timer; this is the save
      await Promise.resolve();
      p.stop();
      const again = await restoreInto(hubA, kv);
      assert.deepEqual(again.getQueryData(["work", "list", "alpha"]), ["kept"]);
    } finally {
      mock.timers.reset();
    }
  });

  it("never saves when stop runs before the restore finished", async () => {
    const kv = memoryKeyValue();
    let writes = 0;
    const counted = {
      ...kv,
      set: async (k: string, v: unknown) => {
        writes++;
        await kv.set(k, v);
      },
    };
    const client = new QueryClient();
    const p = startPersist(client, { ...hubA, storage: counted });
    p.stop();
    await p.ready;
    await client.fetchQuery({ queryKey: ["a"], queryFn: async () => 1, meta: { persist: true } });
    await sleep(10);
    assert.equal(writes, 0);
  });

  it("only a successful query that says meta.persist is stored", () => {
    assert.equal(shouldPersist({ meta: { persist: true }, state: { status: "success" } }), true);
    assert.equal(shouldPersist({ meta: { persist: true }, state: { status: "error" } }), false);
    assert.equal(shouldPersist({ state: { status: "success" } }), false);
    assert.equal(PERSIST_MAX_AGE_MS, 2_592_000_000);
  });

  it("fails open to memory when IndexedDB throws, and stays on memory", async () => {
    const throwing = {
      open: () => {
        throw new Error("SecurityError");
      },
    } as unknown as IDBFactory;
    const kv = idbKeyValue(throwing);
    await kv.set("k", 1);
    assert.equal(await kv.get("k"), 1);
    await kv.delete("k");
    assert.equal(await kv.get("k"), undefined);
    // A database that opens but fails on first use: the failure switches it to memory for good.
    const failingTx = {
      open: () => {
        const r: { onsuccess?: () => void; result?: unknown } = {};
        setTimeout(() => {
          r.result = {
            transaction: () => {
              throw new Error("quota");
            },
          };
          r.onsuccess?.();
        }, 0);
        return r;
      },
    } as unknown as IDBFactory;
    const kv2 = idbKeyValue(failingTx);
    await kv2.set("k", 2);
    assert.equal(await kv2.get("k"), 2);
  });
});

describe("event bridge", () => {
  function fakeHub() {
    const handlers: ((e: { type: string; [k: string]: unknown }) => void)[] = [];
    return {
      subscribe: (_t: string, h: (typeof handlers)[number]) => {
        handlers.push(h);
        return () => undefined;
      },
      emit: (e: { type: string; [k: string]: unknown }) => handlers.forEach((h) => h(e)),
    };
  }
  const seeded = () => {
    const c = new QueryClient();
    for (const k of [
      work.keys.list("alpha", { retired: false }),
      work.keys.requests(),
      work.keys.item("work-alpha-A"),
      work.keys.item("work-alpha-B"),
      work.keys.moves("alpha"),
      work.keys.wolves(),
      work.keys.workspaces(),
    ])
      c.setQueryData(k, 1);
    return c;
  };
  const invalidated = (c: QueryClient) =>
    [
      work.keys.list("alpha", { retired: false }),
      work.keys.requests(),
      work.keys.item("work-alpha-A"),
      work.keys.item("work-alpha-B"),
      work.keys.moves("alpha"),
      work.keys.wolves(),
      work.keys.workspaces(),
    ]
      .filter((k) => c.getQueryState(k)?.isInvalidated)
      .map((k) => k.join("."));

  it("work.graduated and request.decided invalidate lists, requests, every item, the graduation status and the graph", () => {
    for (const type of ["work.graduated", "request.decided"]) {
      const c = new QueryClient();
      const ks = [
        ["work", "list", "alpha"],
        ["work", "requests"],
        ["work", "item", "work-alpha-B"],
        ["work", "graduation", "work-alpha-A"],
        ["graph", "map"],
        ["work", "wolves"],
      ];
      for (const k of ks) c.setQueryData(k, 1);
      const hub = fakeHub();
      startEventBridge(hub, c, [work.events], { debounceMs: 0 });
      hub.emit({ type, data: { itemId: "work-alpha-A" } });
      assert.deepEqual(
        ks.filter((k) => c.getQueryState(k)?.isInvalidated).map((k) => k.join(".")),
        ["work.list.alpha", "work.requests", "work.item.work-alpha-B", "work.graduation.work-alpha-A", "graph.map"],
      );
    }
  });

  it("a graduation refreshes every view: needs-you, thread header and chips, KB lists and activity, graph and work", () => {
    for (const type of ["work.graduated", "request.decided"]) {
      const c = new QueryClient();
      const ks = [
        ["needs-you", "list"],
        ["thread", "t1", "detail"],
        ["thread", "work-record", "work-alpha-F"],
        ["thread", "feature-thread", "work-alpha-F"],
        ["kb", "commits"],
        ["kb", "section", "s"],
        ["activity", "kb-activity", "alpha"],
        ["graph", "map"],
        ["work", "requests"],
        ["work", "wolves"],
      ];
      for (const k of ks) c.setQueryData(k, 1);
      // Topic-aware: the hub sends a work.items frame only to rules subscribed to work.items.
      const subs: ((e: { type: string; [k: string]: unknown }) => void)[] = [];
      const hub = {
        subscribe: (t: string, h: (typeof subs)[number]) => {
          if (t === "work.items") subs.push(h);
          return () => undefined;
        },
      };
      startEventBridge(hub, c, SERVICE_EVENTS, { debounceMs: 0 });
      for (const h of subs) h({ type, data: { itemId: "work-alpha-F" } });
      assert.deepEqual(
        ks.filter((k) => c.getQueryState(k)?.isInvalidated).map((k) => k.join(".")),
        ks.filter((k) => k[1] !== "wolves").map((k) => k.join(".")),
      );
    }
  });

  it("a work event invalidates the lists, the requests and the item it names, not the move choices, wolves or workspaces", () => {
    const c = seeded();
    const hub = fakeHub();
    startEventBridge(hub, c, [work.events], { debounceMs: 0 });
    hub.emit({ type: "work.updated", data: { itemId: "work-alpha-A" } });
    assert.deepEqual(invalidated(c), ["work.list.alpha.[object Object]", "work.requests", "work.item.work-alpha-A"]);
  });

  it("a burst of events waits the service's own debounce, then invalidates once", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const c = seeded();
      const hub = fakeHub();
      startEventBridge(hub, c, [work.events]);
      assert.equal(work.events.debounceMs, 800);
      hub.emit({ type: "work.updated", data: { itemId: "work-alpha-A" } });
      mock.timers.tick(799);
      assert.deepEqual(invalidated(c), []);
      mock.timers.tick(1);
      assert.equal(invalidated(c).includes("work.requests"), true);
    } finally {
      mock.timers.reset();
    }
  });
});

describe("work list paging", () => {
  it("an aborted list throws the abort reason and does not return the pages read so far", async () => {
    const ctl = new AbortController();
    const api = {
      work: {
        list: async () => {
          ctl.abort(new Error("the view left"));
          return { items: [{ id: "a" }], next: "2" };
        },
      },
    };
    await assert.rejects(work.queries.list(api as never, "alpha", { retired: false }).queryFn({ signal: ctl.signal }), /the view left/);
  });
});
