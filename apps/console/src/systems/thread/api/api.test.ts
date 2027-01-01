/** Seam: src/systems/thread/api (SDK wrapper, source switch, watch runner) against a fake V1 client. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSdkThreadApi, runThreadWatch, type ThreadApi, type WatchState } from "./index.ts";

const ev = (id: number, rest: Record<string, unknown>) => ({
  id,
  threadId: "t1",
  at: "2026-12-03T10:00:00.000Z",
  actor: { kind: "wolf" },
  ...rest,
});
const detail = {
  id: "t1",
  wolf: "howler",
  kind: "home",
  title: "T",
  messages: [],
  busy: false,
  lastEventId: 2,
};

interface Call {
  args: Record<string, unknown>;
  opts: Record<string, unknown>;
}
/** A fake V1 threads client with the real method names: each stream call plays the next script (frames with their ids, then end or throw). */
function fakeV1(
  scripts: {
    frames: { id: string; event: unknown }[];
    then: "end" | "throw";
  }[],
) {
  const calls: Call[] = [];
  let n = 0;
  return {
    calls,
    threads: {
      list: async () => ({ items: [] }),
      get: async () => detail,
      getFocus: async () => ({ workspace: null, itemId: null }),
      async *stream(args: Record<string, unknown>, opts: Record<string, unknown> = {}) {
        calls.push({ args, opts });
        const s = scripts[Math.min(n++, scripts.length - 1)]!;
        for (const f of s.frames) {
          (opts.onEventId as ((id: string) => void) | undefined)?.(f.id);
          yield f.event;
        }
        if (s.then === "throw") throw new Error("client gave up");
      },
    },
  };
}

/** A sleep that records the delay and returns at once (or ends on abort), so backoff is observed without waiting. */
function recordedSleep() {
  const delays: number[] = [];
  return {
    delays,
    sleep: async (ms: number) => {
      delays.push(ms);
    },
  };
}

describe("watchThread on the SDK", () => {
  it("opens the stream with a cursor and never a numeric from", async () => {
    const v1 = fakeV1([{ frames: [], then: "end" }]);
    const ctl = new AbortController();
    const api = createSdkThreadApi(v1 as never, {
      sleep: async () => ctl.abort(),
    });
    for await (const _ of api.watchThread("t1", {
      cursor: "boot1:7",
      signal: ctl.signal,
    }))
      void _;
    const first = v1.calls[0]!;
    assert.equal(first.opts.lastEventId, "boot1:7");
    assert.equal("from" in first.args, false);
    assert.equal("from" in first.opts, false);
  });

  it("asks for the newest 200 messages while the reader holds nothing, and for what it holds once it does", async () => {
    const v1 = fakeV1([{ frames: [], then: "end" }]);
    const ctl = new AbortController();
    const api = createSdkThreadApi(v1 as never, { sleep: async () => ctl.abort() });
    let held: string | undefined;
    for await (const _ of api.watchThread("t1", { signal: ctl.signal, since: () => held })) void _;
    const { freshQuery } = v1.calls[0]!.opts as { freshQuery?: () => unknown };
    assert.deepEqual(freshQuery?.(), { limit: 200 });
    held = "entry-4";
    assert.deepEqual(freshQuery?.(), { since: "entry-4" });
  });

  it("reports an undefined cursor when the server answers a resume with a resync", async () => {
    const v1 = fakeV1([
      { frames: [{ id: "boot2:1", event: { type: "resync" } }], then: "end" },
      { frames: [], then: "end" },
    ]);
    const ctl = new AbortController();
    const api = createSdkThreadApi(v1 as never, {
      sleep: async () => ctl.abort(),
    });
    const cursors: Array<string | undefined> = [];
    for await (const _ of api.watchThread("t1", {
      cursor: "boot1:7",
      signal: ctl.signal,
      onCursor: (c) => cursors.push(c),
    }))
      void _;
    assert.equal(cursors[cursors.length - 1], undefined);
  });

  it("reopens at once after a close that delivered frames, so a turn that starts next is live with no delay", async () => {
    const v1 = fakeV1([
      {
        frames: [
          {
            id: "boot1:8",
            event: ev(8, { type: "turn-end", turnId: "a", reason: "complete" }),
          },
        ],
        then: "end",
      },
      {
        frames: [{ id: "boot1:9", event: ev(9, { type: "turn-start", turnId: "b" }) }],
        then: "end",
      },
      { frames: [], then: "end" },
    ]);
    const ctl = new AbortController();
    const rs = recordedSleep();
    let t = 0;
    const api = createSdkThreadApi(v1 as never, {
      now: () => (t += 5000), // each stream stayed open for a normal turn
      sleep: async (ms) => {
        await rs.sleep(ms);
        ctl.abort();
      },
    });
    const seen: number[] = [];
    for await (const e of api.watchThread("t1", {
      cursor: "boot1:7",
      signal: ctl.signal,
    }))
      seen.push((e as { id: number }).id);
    assert.deepEqual(seen, [8, 9]);
    // Only the empty third close waits; the two closes with frames reopened without any sleep.
    assert.deepEqual(rs.delays, [1000]);
    assert.equal(v1.calls.length, 3);
  });

  it("spaces reopens by a floor delay when streams close within a second, even with frames or a resync", async () => {
    const v1 = fakeV1([
      {
        frames: [{ id: "boot1:8", event: ev(8, { type: "snapshot" }) }],
        then: "end",
      },
      { frames: [{ id: "boot2:1", event: { type: "resync" } }], then: "end" },
      {
        frames: [{ id: "boot1:9", event: ev(9, { type: "snapshot" }) }],
        then: "end",
      },
    ]);
    const ctl = new AbortController();
    const rs = recordedSleep();
    const api = createSdkThreadApi(v1 as never, {
      now: () => 0, // every stream closes at the instant it opened
      sleep: async (ms) => {
        await rs.sleep(ms);
        if (rs.delays.length === 3) ctl.abort();
      },
    });
    for await (const _ of api.watchThread("t1", {
      cursor: "boot1:7",
      signal: ctl.signal,
    }))
      void _;
    assert.deepEqual(rs.delays, [250, 250, 250]);
  });

  it("reopens from the last cursor after a clean close, and only empty closes back off", async () => {
    const v1 = fakeV1([
      {
        frames: [{ id: "boot1:8", event: ev(8, { type: "turn-start", turnId: "a" }) }],
        then: "end",
      },
      { frames: [], then: "end" },
      { frames: [], then: "end" },
      {
        frames: [
          {
            id: "boot1:9",
            event: ev(9, { type: "turn-end", turnId: "a", reason: "complete" }),
          },
        ],
        then: "end",
      },
      { frames: [], then: "end" },
    ]);
    const ctl = new AbortController();
    const rs = recordedSleep();
    let t = 0;
    const api = createSdkThreadApi(v1 as never, {
      now: () => (t += 5000), // streams stay open for a normal turn
      sleep: async (ms) => {
        await rs.sleep(ms);
        if (rs.delays.length === 3) ctl.abort();
      },
    });
    const seen: number[] = [];
    for await (const e of api.watchThread("t1", {
      cursor: "boot1:7",
      signal: ctl.signal,
    }))
      seen.push((e as { id: number }).id);
    assert.deepEqual(seen, [8, 9]);
    assert.deepEqual(
      v1.calls.map((c) => c.opts.lastEventId),
      ["boot1:7", "boot1:8", "boot1:8", "boot1:8", "boot1:9"],
    );
    // A close with frames reopens at once; two empty closes back off 1 s, 2 s (an older wolfd's immediate [DONE] never hot-loops); a frame resets to 1 s.
    assert.deepEqual(rs.delays, [1000, 2000, 1000]);
  });

  it("caps the idle backoff at 30 s", async () => {
    const v1 = fakeV1([{ frames: [], then: "end" }]);
    const ctl = new AbortController();
    const rs = recordedSleep();
    const api = createSdkThreadApi(v1 as never, {
      sleep: async (ms) => {
        await rs.sleep(ms);
        if (rs.delays.length === 8) ctl.abort();
      },
    });
    for await (const _ of api.watchThread("t1", { signal: ctl.signal })) void _;
    assert.deepEqual(rs.delays, [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  });

  it("surfaces a failure the client gave up on instead of retrying", async () => {
    const v1 = fakeV1([{ frames: [], then: "throw" }]);
    const api = createSdkThreadApi(v1 as never, { sleep: async () => {} });
    await assert.rejects(async () => {
      for await (const _ of api.watchThread("t1")) void _;
    }, /client gave up/);
    assert.equal(v1.calls.length, 1);
  });

  it("an abort during the sleep ends the watch at once", async () => {
    const v1 = fakeV1([{ frames: [], then: "end" }]);
    const ctl = new AbortController();
    const api = createSdkThreadApi(v1 as never); // the real sleep, 1 s
    const done = (async () => {
      for await (const _ of api.watchThread("t1", { signal: ctl.signal })) void _;
    })();
    await new Promise((r) => setTimeout(r, 20));
    const t0 = Date.now();
    ctl.abort();
    await done;
    assert.ok(Date.now() - t0 < 200);
  });

  it("reports connecting data as live on the first frame and reconnecting while it waits to reopen", async () => {
    const v1 = fakeV1([
      {
        frames: [
          {
            id: "boot1:1",
            event: ev(1, { type: "turn-end", turnId: "a", reason: "complete" }),
          },
        ],
        then: "end",
      },
      { frames: [], then: "end" },
    ]);
    const ctl = new AbortController();
    const states: string[] = [];
    let t = 0;
    const api = createSdkThreadApi(v1 as never, {
      now: () => (t += 5000), // streams stay open for a normal turn
      sleep: async () => ctl.abort(),
    });
    for await (const _ of api.watchThread("t1", {
      signal: ctl.signal,
      onState: (s) => states.push(s),
    }))
      void _;
    assert.deepEqual(states, ["live", "reconnecting", "reconnecting"]);
  });
});

describe("runThreadWatch", () => {
  const api = (over: Partial<ThreadApi>): ThreadApi => ({
    snapshotFirst: false,
    listThreads: async () => [],
    getThreadFocus: async () => ({ workspace: null, itemId: null }),
    submit: async () => ({ messageId: "m", disposition: "started" }) as never,
    abort: async () => {},
    answerCard: async () => ({}),
    skipCard: async () => ({}),
    getThread: async () => detail as never,
    async *watchThread() {},
    ...over,
  });

  it("on the SDK path opens without a cursor and never reads the detail: the first snapshot builds the view", async () => {
    const opened: unknown[] = [];
    let reads = 0;
    const events: string[] = [];
    await runThreadWatch({
      api: api({
        snapshotFirst: true,
        getThread: async () => {
          reads++;
          return detail as never;
        },
        async *watchThread(_id, o) {
          opened.push(o?.cursor);
          yield ev(1, { type: "snapshot", upToId: 4, thread: detail }) as never;
        },
      }),
      id: "t1",
      onDetail: () => events.push("detail"),
      onEvent: (e) => events.push(e.type),
      signal: new AbortController().signal,
    });
    assert.deepEqual(opened, [undefined]);
    assert.equal(reads, 0);
    assert.deepEqual(events, ["snapshot"]);
  });

  it("on the SDK path with no snapshot in time it reads the detail once and shows Reconnecting; a later snapshot replaces it", async () => {
    const ctl = new AbortController();
    let reads = 0;
    const events: string[] = [];
    const states: WatchState[] = [];
    let read!: () => void;
    const gate = new Promise<void>((r) => {
      read = r;
    });
    const run = runThreadWatch({
      api: api({
        snapshotFirst: true,
        getThread: async () => {
          reads++;
          read();
          return detail as never;
        },
        async *watchThread() {
          await gate;
          await new Promise((r) => setTimeout(r, 5));
          yield ev(1, { type: "snapshot", upToId: 4, thread: detail }) as never;
          await new Promise<void>((r) => ctl.signal.addEventListener("abort", () => r()));
        },
      }),
      id: "t1",
      snapshotWaitMs: 5,
      onDetail: () => events.push("detail"),
      onEvent: (e) => {
        events.push(e.type);
      },
      onState: (s) => states.push(s),
      signal: ctl.signal,
    });
    await new Promise((r) => setTimeout(r, 60));
    ctl.abort();
    await run;
    assert.equal(reads, 1);
    assert.deepEqual(events, ["detail", "snapshot"]);
    assert.deepEqual(states, ["connecting", "reconnecting", "live"]);
  });

  it("on the SDK path reports a detail that fails to parse when no snapshot came, instead of leaving the page loading", async () => {
    const ctl = new AbortController();
    const errors: unknown[] = [];
    const run = runThreadWatch({
      api: api({
        snapshotFirst: true,
        getThread: async () => {
          throw new Error("pendingCards.0.raisedAt: required");
        },
        async *watchThread() {
          await new Promise<void>((r) => ctl.signal.addEventListener("abort", () => r()));
        },
      }),
      id: "t1",
      snapshotWaitMs: 5,
      onDetail: () => {},
      onEvent: () => {},
      onError: (e) => errors.push(e),
      signal: ctl.signal,
    });
    await new Promise((r) => setTimeout(r, 40));
    ctl.abort();
    await run;
    assert.equal((errors[0] as Error | undefined)?.message, "pendingCards.0.raisedAt: required");
  });

  it("a detail that answers after the snapshot is dropped", async () => {
    const ctl = new AbortController();
    const events: string[] = [];
    let release!: (d: unknown) => void;
    const late = new Promise((r) => {
      release = r;
    });
    const run = runThreadWatch({
      api: api({
        snapshotFirst: true,
        getThread: () => late as never,
        async *watchThread() {
          await new Promise((r) => setTimeout(r, 15));
          yield ev(1, { type: "snapshot", upToId: 4, thread: detail }) as never;
          await new Promise<void>((r) => ctl.signal.addEventListener("abort", () => r()));
        },
      }),
      id: "t1",
      snapshotWaitMs: 5,
      onDetail: () => events.push("detail"),
      onEvent: (e) => events.push(e.type),
      signal: ctl.signal,
    });
    await new Promise((r) => setTimeout(r, 40)); // the read started at 5 ms, the snapshot came at 15 ms
    release(detail);
    await new Promise((r) => setTimeout(r, 5));
    ctl.abort();
    await run;
    assert.deepEqual(events, ["snapshot"]);
  });

  it("when the stream fails before any snapshot it reads the detail once, then reports offline", async () => {
    const states: WatchState[] = [];
    const events: string[] = [];
    let reads = 0;
    await runThreadWatch({
      api: api({
        snapshotFirst: true,
        getThread: async () => {
          reads++;
          return detail as never;
        },
        async *watchThread() {
          throw new Error("Failed to fetch");
        },
      }),
      id: "t1",
      snapshotWaitMs: 10_000,
      onDetail: () => events.push("detail"),
      onEvent: () => {},
      onState: (s) => states.push(s),
      onError: () => events.push("error"),
      signal: new AbortController().signal,
    });
    assert.equal(reads, 1);
    assert.deepEqual(events, ["detail", "error"]);
    assert.deepEqual(states, ["connecting", "offline"]);
  });

  it("on the /api path reads the detail first, then follows", async () => {
    const events: string[] = [];
    await runThreadWatch({
      api: api({
        async *watchThread() {
          yield ev(5, { type: "turn-start", turnId: "a" }) as never;
        },
      }),
      id: "t1",
      onDetail: () => events.push("detail"),
      onEvent: (e) => events.push(e.type),
      signal: new AbortController().signal,
    });
    assert.deepEqual(events, ["detail", "turn-start"]);
  });

  it("opens on 25 messages, then reaches back to the newest compaction before it shows the page (TH-10.1/.4)", async () => {
    const m = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      role: "user",
      text: id,
      at: "2026-12-03T10:00:00.000Z",
      ...extra,
    });
    const asked: { limit?: number; before?: string }[] = [];
    let shown: string[] = [];
    await runThreadWatch({
      api: api({
        getThread: async (_id, o) => {
          asked.push({ ...o });
          const page =
            o?.before === "m3"
              ? {
                  messages: [m("m1"), m("m2", { compaction: { summary: "s" } })],
                  hasMore: true,
                }
              : { messages: [m("m3"), m("m4")], hasMore: true };
          return { ...detail, ...page } as never;
        },
      }),
      id: "t1",
      onDetail: (d) => {
        shown = d.messages.map((x) => x.id);
      },
      onEvent: () => {},
      signal: new AbortController().signal,
    });
    assert.deepEqual(asked, [{ limit: 25 }, { limit: 25, before: "m3" }]);
    assert.deepEqual(shown, ["m1", "m2", "m3", "m4"]);
  });

  it("a failed reload after a resync does not end the watch; it retries and the watch goes on", async () => {
    let reads = 0;
    const details: number[] = [];
    const events: string[] = [];
    await runThreadWatch({
      api: api({
        getThread: async () => {
          reads++;
          if (reads === 2) throw new Error("hub busy"); // the reload after the resync fails once
          return { ...detail, lastEventId: reads === 1 ? 2 : 40 } as never;
        },
        async *watchThread() {
          yield { type: "resync" } as never;
          yield ev(41, { type: "turn-start", turnId: "a" }) as never;
        },
      }),
      id: "t1",
      retryDelayMs: 0,
      onDetail: (d) => details.push(d.lastEventId),
      onEvent: (e) => events.push(e.type),
      signal: new AbortController().signal,
    });
    assert.deepEqual(details, [2, 40]);
    assert.deepEqual(events, ["turn-start"]);
  });

  it("a late answer for a thread that was switched away from never reaches the view", async () => {
    const ctlA = new AbortController();
    let release!: (d: unknown) => void;
    const late = new Promise((r) => {
      release = r;
    });
    const got: string[] = [];
    const run = runThreadWatch({
      api: api({ getThread: () => late as never }),
      id: "A",
      onDetail: (d) => got.push(d.id),
      onEvent: () => got.push("event"),
      signal: ctlA.signal,
    });
    ctlA.abort(); // the view moved on to thread B
    release({ ...detail, id: "A" });
    await run;
    assert.deepEqual(got, []);
  });

  it("reports connecting, then offline when the watch fails for good", async () => {
    const states: WatchState[] = [];
    const errors: unknown[] = [];
    await runThreadWatch({
      api: api({
        snapshotFirst: true,
        async *watchThread() {
          throw new Error("gone");
        },
      }),
      id: "t1",
      onDetail: () => {},
      onEvent: () => {},
      onState: (s) => states.push(s),
      onError: (e) => errors.push(e),
      signal: new AbortController().signal,
    });
    assert.deepEqual(states, ["connecting", "offline"]);
    assert.equal(errors.length, 1);
  });
});

describe("uploadAttachment on the SDK", () => {
  it("sends the file as raw bytes to its thread through attachments.uploadToThread", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const stored = {
      id: "a1",
      name: "pic.png",
      mimeType: "image/png",
      size: 3,
    };
    const client = {
      ...fakeV1([]),
      attachments: {
        uploadToThread: async (args: Record<string, unknown>) => {
          sent.push(args);
          return stored;
        },
      },
    };
    const api = createSdkThreadApi(client as never);
    const file = new File([new Uint8Array([1, 2, 3])], "pic.png", {
      type: "image/png",
    });
    assert.deepEqual(await api.uploadAttachment!("t1", file), stored);
    assert.equal(sent[0]!.body, file);
    assert.deepEqual({ path: sent[0]!.path, name: sent[0]!.name, mime: sent[0]!.mime }, { path: { id: "t1" }, name: "pic.png", mime: "image/png" });
    assert.equal("dataBase64" in ((sent[0]!.body as object) ?? {}), false);
  });
});

describe("runThreadWatch on a fresh open answered by a replay", () => {
  let reads = 0;
  const replay = async (frames: Record<string, unknown>[], reread?: () => never) => {
    reads = 0;
    const ctl = new AbortController();
    const seen: string[] = [];
    let release!: () => void;
    const answer = new Promise<void>((r) => (release = r));
    const run = runThreadWatch({
      api: {
        snapshotFirst: true,
        getThread: async () => {
          if (reads++ && reread) reread();
          await answer;
          return detail as never;
        },
        async *watchThread() {
          for (const [i, f] of frames.entries()) yield ev(i + 1, f) as never;
          await new Promise<void>((r) => ctl.signal.addEventListener("abort", () => r()));
        },
      } as unknown as ThreadApi,
      id: "t1",
      snapshotWaitMs: 60_000,
      onDetail: () => seen.push("detail"),
      onEvent: (e) => seen.push(e.type),
      onError: () => seen.push("error"),
      signal: ctl.signal,
    });
    await new Promise((r) => setTimeout(r, 10));
    release();
    await new Promise((r) => setTimeout(r, 10));
    ctl.abort();
    await run;
    return seen;
  };
  const start = { type: "turn-start", turnId: "turn-1" };

  it("reads the detail once the turn has opened, without waiting", async () => {
    assert.deepEqual(await replay([{ type: "message" }, start]), ["message", "turn-start", "detail"]);
  });

  it("reads again when the turn ended while the detail was being read", async () => {
    assert.deepEqual(await replay([start, { type: "turn-end", turnId: "turn-1" }]), ["turn-start", "turn-end", "detail"]);
    assert.equal(reads, 2);
  });

  it("reads again when a message or a card arrived while the detail was being read", async () => {
    await replay([start, { type: "message" }]);
    assert.equal(reads, 2);
    await replay([start, { type: "card-pending" }]);
    assert.equal(reads, 2);
  });

  it("shows the detail it has when reading again fails", async () => {
    const seen = await replay([start, { type: "message" }], () => {
      throw new Error("503");
    });
    assert.deepEqual(seen, ["turn-start", "message", "detail"]);
  });
});
