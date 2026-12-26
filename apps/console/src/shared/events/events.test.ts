import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { describe, it } from "node:test";
import { EventsQuerySchema, V1_EVENT_GROUPS, V1_EVENT_TYPES } from "@wolfpack/protocol";
import { createEventHub, DEFAULT_TOPIC_TYPES, NOT_YET_EMITTED, type OpenArgs } from "./hub.ts";
import { setTypeSupported } from "./capabilities.ts";
import { enabledTopics, SHELL_TOPICS } from "./topics.ts";
import { cacheDropped } from "../query/cache-drop.ts";

/** A stand-in for the SDK stream: every open() is one connection the test feeds, ends or fails by hand. */
function fakeStream() {
  const opens: OpenArgs[] = [];
  const feeds: Array<{ push(id: string | undefined, ev: unknown): void; end(): void; fail(e: unknown): void }> = [];
  const open = (a: OpenArgs): AsyncIterable<unknown> => {
    opens.push(a);
    const queue: Array<{ ev?: unknown; done?: true; err?: unknown }> = [];
    let wake: (() => void) | undefined;
    const put = (x: (typeof queue)[number]) => {
      queue.push(x);
      wake?.();
    };
    feeds.push({
      push: (id, ev) => {
        if (id) a.onEventId(id);
        put({ ev });
      },
      end: () => put({ done: true }),
      fail: (err) => put({ err }),
    });
    return {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          while (queue.length === 0)
            await new Promise<void>((r) => {
              wake = r;
              a.signal.addEventListener("abort", () => r(), { once: true });
            });
          if (a.signal.aborted) return;
          const x = queue.shift()!;
          if (x.err) throw x.err;
          if (x.done) return;
          yield x.ev;
        }
      },
    };
  };
  return { open, opens, feeds };
}
const topicsOf = (...ts: string[]) => [...new Set(ts.flatMap((t) => DEFAULT_TOPIC_TYPES[t] ?? []))].sort().join(",");

describe("default topic types", () => {
  it("builds a types query EventsQuerySchema accepts for every combination of manifest topics, naming only v1 types or groups", () => {
    const topics = Object.keys(DEFAULT_TOPIC_TYPES);
    for (let mask = 1; mask < 1 << topics.length; mask++) {
      const types = topicsOf(...topics.filter((_, i) => mask & (1 << i)));
      if (types === "") continue; // nothing to ask: the hub opens no connection (next test)
      const parsed = EventsQuerySchema.safeParse({ types });
      assert.ok(parsed.success, `${types}: ${parsed.success ? "" : parsed.error.message}`);
    }
    for (const t of Object.values(DEFAULT_TOPIC_TYPES).flat()) {
      assert.ok((V1_EVENT_TYPES as string[]).includes(t) || (t.endsWith(".*") && V1_EVENT_GROUPS.includes(t.slice(0, -2))), `${t} is not a v1 type or group`);
    }
  });

  it("leaves presence.load out of the types until the hub is known to support it, then re-subscribes with it", () => {
    const s = fakeStream();
    const hub = createEventHub({ open: s.open });
    hub.subscribe("kb.changed", () => {});
    hub.subscribe("pack.load", () => {});
    assert.equal(s.opens.at(-1)!.types, "kb.*");
    setTypeSupported("presence.load", true);
    assert.equal(s.opens.at(-1)!.types, "kb.*,presence.load");
    setTypeSupported("presence.load", false);
    hub.close();
  });

  it("keeps a topic with no v1 event out of the query and opens no connection for it alone", () => {
    assert.deepEqual([...NOT_YET_EMITTED].sort(), ["memory.observations", "pack.activity"]);
    for (const t of NOT_YET_EMITTED) assert.deepEqual(DEFAULT_TOPIC_TYPES[t], []);
    const s = fakeStream();
    const hub = createEventHub({ open: s.open });
    hub.subscribe("memory.observations", () => {});
    assert.equal(s.opens.length, 0);
    hub.subscribe("kb.changed", () => {});
    assert.equal(s.opens.at(-1)!.types, "kb.*");
    hub.close();
  });

  it("asks for activity frames while a pack.activity subscriber is there, with the one cheap type so the hub does not stream everything, and stops when it leaves", async () => {
    const s = fakeStream();
    const hub = createEventHub({ open: s.open });
    const frames: unknown[] = [];
    const off = hub.subscribe("pack.activity", (e) => frames.push(e.event));
    assert.equal(s.opens.length, 1);
    assert.equal(s.opens[0]!.types, "pack.revision"); // never empty: absent types means every event type to the hub
    assert.equal(s.opens[0]!.activity, true);
    s.feeds[0]!.push(undefined, { type: "pack.activity", at: "t", event: { verb: "thread-active" } });
    s.feeds[0]!.push("b:1", { type: "graph.changed" });
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(frames, [{ verb: "thread-active" }]);
    const g = hub.subscribe("graph.changed", () => {});
    assert.equal(s.opens.at(-1)!.types, "graph.changed");
    assert.equal(s.opens.at(-1)!.activity, true);
    off();
    assert.equal(s.opens.at(-1)!.activity, false);
    g();
    hub.close();
  });

  it("switching activity frames on or off reopens from the last id and tells nobody to re-read when the event types stay the same", async () => {
    const s = fakeStream();
    const hub = createEventHub({ open: s.open });
    let resyncs = 0;
    hub.onResync(() => resyncs++);
    hub.subscribe("kb.changed", () => {});
    s.feeds[0]!.push("b:7", { type: "kb.entry" });
    await tick();
    const off = hub.subscribe("pack.activity", () => {});
    assert.equal(s.opens.length, 2);
    assert.equal(s.opens[1]!.activity, true);
    assert.equal(s.opens[1]!.lastEventId, "b:7");
    off();
    assert.equal(s.opens.length, 3);
    assert.equal(s.opens[2]!.activity, false);
    assert.equal(s.opens[2]!.lastEventId, "b:7");
    assert.equal(resyncs, 0);
    hub.close();
  });

  it("delivers a v1 frame to the topic its group maps to, and a stream.resync to every subscriber", async () => {
    const s = fakeStream();
    const hub = createEventHub({ open: s.open });
    const seen: string[] = [];
    let resyncs = 0;
    hub.subscribe("work.items", (e) => seen.push(e.type), { onResync: () => resyncs++ });
    s.feeds[0]!.push("b:1", { type: "request.created" });
    s.feeds[0]!.push("b:2", { type: "kb.committed" });
    s.feeds[0]!.push("b:3", { type: "stream.resync" });
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(seen, ["request.created"]);
    assert.equal(resyncs, 1);
    hub.close();
  });

  it("passes the query the hub builds through the real browser client's events.stream without invalid_local", async () => {
    const mem = new Map<string, string>();
    const localStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    };
    Object.assign(globalThis, { localStorage, window: Object.assign(parseHTML("<html><body></body></html>").window, { localStorage }) });
    const { createRuntime } = await import("../app/runtime.ts");
    const realFetch = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response("", { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch;
    try {
      const rt = await createRuntime([], { desktopBundle: false });
      const s = fakeStream();
      const hub = createEventHub({ open: s.open });
      hub.subscribe("work.items", () => {});
      hub.subscribe("pack.machines", () => {});
      hub.subscribe("pack.activity", () => {});
      const types = s.opens.at(-1)!.types;
      const ctl = new AbortController();
      let err: unknown;
      try {
        const it = rt.client.api.events.stream({ query: { types } }, { signal: ctl.signal, onEventId: () => {} })[Symbol.asyncIterator]();
        const next = it.next().catch((e: unknown) => {
          err = e;
        });
        await new Promise((r) => setTimeout(r, 30));
        ctl.abort();
        await next;
      } catch (e) {
        err = e;
      }
      assert.notEqual((err as { code?: string } | undefined)?.code, "invalid_local");
      hub.close();
      // The runtime's own hub, with only a pack.activity consumer, puts activity=1 on the request URL.
      urls.length = 0;
      const off = rt.hub.subscribe("pack.activity", () => {});
      await new Promise((r) => setTimeout(r, 50));
      off();
      assert.ok(
        urls.some((u) => new URL(u, "http://hub").searchParams.get("activity") === "1"),
        `urls: ${JSON.stringify(urls)}`,
      );
      rt.dispose();
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

const tick = () => new Promise((r) => setTimeout(r, 5));
const m = (id: string, required: boolean, topics: string[], consumes: Array<{ system: string; topic: string }> = []) =>
  ({ id, required, topics, consumes }) as never;

describe("event hub", () => {
  it("delivers each event only to subscribers of its topic", async () => {
    const s = fakeStream();
    const hub = createEventHub({ open: s.open });
    const work: string[] = [];
    const act: string[] = [];
    hub.subscribe("work.items", (e) => work.push(e.type));
    hub.subscribe("pack.machines", (e) => act.push(e.type));
    assert.equal(s.opens.length, 2);
    s.feeds[1]!.push("b:1", { type: "work.updated" });
    s.feeds[1]!.push("b:2", { type: "machine.online" });
    await tick();
    assert.deepEqual(work, ["work.updated"]);
    assert.deepEqual(act, ["machine.online"]);
    hub.close();
  });

  it("asks the hub for exactly the subscribed topics and nothing without a subscriber", async () => {
    const s = fakeStream();
    const hub = createEventHub({ open: s.open });
    assert.equal(s.opens.length, 0);
    const off = hub.subscribe("pack.machines", () => {});
    assert.equal(s.opens[0]!.types, "machine.*,pack.revision,presence.changed");
    off();
    assert.deepEqual(hub.activeTopics(), []);
    assert.ok(s.opens[0]!.signal.aborted);
    hub.close();
  });

  it("resumes from the last id after the stream ends and after the topics change", async () => {
    const s = fakeStream();
    const hub = createEventHub({ open: s.open, retryBaseMs: 1 });
    hub.subscribe("work.items", () => {});
    s.feeds[0]!.push("b:7", { type: "work.updated" });
    await tick();
    s.feeds[0]!.end();
    await tick();
    await tick();
    assert.equal(s.opens.length, 2);
    assert.equal(s.opens[1]!.lastEventId, "b:7");
    s.feeds[1]!.push("b:9", undefined);
    hub.subscribe("pack.machines", () => {});
    assert.equal(s.opens.length, 3);
    assert.equal(s.opens[2]!.types, "machine.*,pack.revision,presence.changed,request.*,work.*");
    hub.close();
  });

  it("reopens without a cursor and tells subscribers to re-read when the topics change", async () => {
    const s = fakeStream();
    const hub = createEventHub({ open: s.open });
    let resyncs = 0;
    hub.subscribe("work.items", () => {}, { onResync: () => resyncs++ });
    s.feeds[0]!.push("b:9", { type: "work.updated" });
    await tick();
    hub.subscribe("pack.machines", () => {});
    assert.equal(s.opens.length, 2);
    assert.equal(s.opens[1]!.lastEventId, undefined);
    assert.equal(resyncs, 1);
    hub.close();
  });

  it("reconnects with the last id after the stream throws", async () => {
    const s = fakeStream();
    const errors: unknown[] = [];
    const hub = createEventHub({ open: s.open, retryBaseMs: 1, onError: (e) => errors.push(e) });
    hub.subscribe("work.items", () => {});
    s.feeds[0]!.push("b:3", { type: "work.updated" });
    await tick();
    s.feeds[0]!.fail(new Error("gave up"));
    await tick();
    await tick();
    assert.equal(errors.length, 1);
    assert.equal(s.opens.length, 2);
    assert.equal(s.opens[1]!.lastEventId, "b:3");
    hub.close();
  });

  it("tells subscribers to re-read on resync", async () => {
    const s = fakeStream();
    const hub = createEventHub({ open: s.open });
    let topicResyncs = 0;
    let globalResyncs = 0;
    const seen: string[] = [];
    hub.subscribe("work.items", (e) => seen.push(e.type), { onResync: () => topicResyncs++ });
    hub.onResync(() => globalResyncs++);
    s.feeds[0]!.push("b:1", { type: "resync" });
    await tick();
    assert.deepEqual([topicResyncs, globalResyncs, seen], [1, 1, []]);
    hub.close();
  });

  it("drops a topic that is not allowed and reopens when it becomes allowed", async () => {
    const s = fakeStream();
    const hub = createEventHub({ open: s.open });
    hub.setAllowedTopics(new Set(["work.items"]));
    hub.subscribe("pack.machines", () => {});
    hub.subscribe("work.items", () => {});
    assert.deepEqual(hub.activeTopics(), ["work.items"]);
    hub.setAllowedTopics(new Set(["work.items", "pack.machines"]));
    assert.deepEqual(hub.activeTopics(), ["pack.machines", "work.items"]);
    hub.close();
  });

  it("keeps the shell's needs-you subscription, asking only for needs-you.changed, with Work and Threads switched off", async () => {
    const s = fakeStream();
    const hub = createEventHub({ open: s.open });
    const systems = [
      { id: "work", required: false, topics: ["work.items"], consumes: [] },
      { id: "thread", required: false, topics: ["work.items"], consumes: [] },
    ] as never;
    hub.setAllowedTopics(new Set([...enabledTopics(systems, ["work", "thread"]), ...SHELL_TOPICS]));
    hub.subscribe("work.items", () => {});
    hub.subscribe("needs-you", () => {});
    assert.deepEqual(hub.activeTopics(), ["needs-you"]);
    assert.equal(s.opens[0]!.types, "needs-you.changed");
    hub.close();
  });

  it("pauses on a 401 and reopens with the last id when resume is called", async () => {
    const s = fakeStream();
    const errors: unknown[] = [];
    const hub = createEventHub({ open: s.open, retryBaseMs: 1, onError: (e) => errors.push(e) });
    hub.subscribe("work.items", () => {});
    s.feeds[0]!.push("b:4", { type: "work.updated" });
    await tick();
    s.feeds[0]!.fail(Object.assign(new Error("401"), { status: 401 }));
    await tick();
    await tick();
    assert.equal(errors.length, 1);
    assert.equal(s.opens.length, 1);
    hub.resume();
    assert.equal(s.opens.length, 2);
    assert.equal(s.opens[1]!.lastEventId, "b:4");
    hub.close();
  });
});

describe("event hub pause rules", () => {
  const fail401 = () => Object.assign(new Error("401"), { status: 401 });

  it("stays paused through a new subscribe after a 401 and reopens only on resume", async () => {
    const s = fakeStream();
    const hub = createEventHub({ open: s.open, retryBaseMs: 1 });
    hub.subscribe("work.items", () => {});
    s.feeds[0]!.fail(fail401());
    await tick();
    hub.subscribe("pack.machines", () => {});
    await tick();
    assert.equal(s.opens.length, 1);
    hub.resume();
    assert.equal(s.opens.length, 2);
    hub.close();
  });

  it("pauses on any non-retryable 4xx and reports it, but retries network errors and 5xx", async () => {
    const s = fakeStream();
    const errors: unknown[] = [];
    const hub = createEventHub({ open: s.open, retryBaseMs: 1, onError: (e) => errors.push(e) });
    hub.subscribe("work.items", () => {});
    s.feeds[0]!.fail(Object.assign(new Error("503"), { status: 503 }));
    await tick();
    await tick();
    assert.equal(s.opens.length, 2);
    s.feeds[1]!.fail(new TypeError("Failed to fetch"));
    await tick();
    await tick();
    assert.equal(s.opens.length, 3);
    s.feeds[2]!.fail(Object.assign(new Error("403"), { status: 403 }));
    await tick();
    await tick();
    assert.equal(s.opens.length, 3);
    assert.equal(errors.length, 3);
    hub.close();
  });

  it("opens without a cursor and tells subscribers to re-read when the topics shrink to none and then grow back", async () => {
    const s = fakeStream();
    const hub = createEventHub({ open: s.open });
    let resyncs = 0;
    hub.subscribe("work.items", () => {}, { onResync: () => resyncs++ });
    s.feeds[0]!.push("b:7", { type: "work.updated" });
    await tick();
    hub.setAllowedTopics(new Set());
    assert.deepEqual(hub.activeTopics(), []);
    hub.setAllowedTopics(null);
    assert.equal(s.opens.length, 2);
    assert.equal(s.opens[1]!.lastEventId, undefined);
    assert.equal(resyncs, 1);
    hub.close();
  });
});

describe("optional event types", () => {
  const settle = () => new Promise<void>((r) => setTimeout(r, 5));
  const refused = () => Object.assign(new Error("unknown event type"), { status: 400 });

  it("are forgotten when the data layer drops its cache: another hub may not know them", () => {
    const s = fakeStream();
    const hub = createEventHub({ open: s.open });
    hub.subscribe("kb.changed", () => {});
    hub.subscribe("pack.skills", () => {});
    setTypeSupported("pack.skills-changed", true);
    cacheDropped();
    assert.equal(s.opens.at(-1)!.types, "kb.*");
    hub.close();
  });

  it("are dropped when the hub refuses the stream for them, and the stream goes on", async () => {
    const s = fakeStream();
    const hub = createEventHub({ open: s.open });
    setTypeSupported("pack.skills-changed", true);
    setTypeSupported("presence.load", true);
    hub.subscribe("kb.changed", () => {});
    hub.subscribe("pack.skills", () => {});
    hub.subscribe("pack.load", () => {});
    s.feeds.at(-1)!.fail(refused());
    await settle();
    assert.equal(s.opens.at(-1)!.types, "kb.*");
    assert.equal(s.opens.at(-1)!.signal.aborted, false);
    // Without an optional type to blame, a 400 pauses as before.
    const count = s.opens.length;
    s.feeds.at(-1)!.fail(refused());
    await settle();
    assert.equal(s.opens.length, count);
    hub.close();
  });
});

describe("enabledTopics", () => {
  const systems = [
    m("pack", true, ["pack.activity", "pack.machines"]),
    m("work", true, ["work.items"]),
    m("memory", false, ["memory.observations"]),
    m("graph", false, [], [{ system: "pack", topic: "pack.activity" }]),
  ];
  it("stops the topics of a system that is off", () => {
    assert.deepEqual([...enabledTopics(systems, ["memory" as never])].sort(), ["pack.activity", "pack.machines", "work.items"]);
  });
  it("keeps a consumed topic while its consumer is on, even when the owner is off", () => {
    const owner = [m("pack", false, ["pack.activity"]), systems[3]!];
    assert.deepEqual([...enabledTopics(owner, ["pack" as never])], ["pack.activity"]);
    assert.deepEqual([...enabledTopics(owner, ["pack" as never, "graph" as never])], []);
  });
  it("never switches a required system off", () => {
    assert.ok(enabledTopics(systems, ["work" as never]).has("work.items"));
  });
});
