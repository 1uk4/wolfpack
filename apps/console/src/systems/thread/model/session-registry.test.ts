/** Seam: src/systems/thread/model/session-registry (acquireSession): one live stream per thread however many views hold it. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { acquireSession, MAX_CACHED_SESSIONS } from "./session-registry.ts";

const detail = { id: "howler/f1", wolf: "howler", kind: "feature", title: "F", messages: [], busy: false, lastEventId: 1 };

function fakeApi() {
  const watch = { opened: 0, closed: 0 };
  const api = {
    snapshotFirst: true,
    getThread: async () => detail,
    watchThread: async function* (_id: string, o?: { signal?: AbortSignal; onState?: (s: "live") => void }) {
      watch.opened += 1;
      o?.onState?.("live");
      await new Promise<void>((resolve) => {
        if (o?.signal?.aborted) return resolve();
        o?.signal?.addEventListener("abort", () => resolve());
      });
      watch.closed += 1;
    },
  };
  return { api: api as never, watch };
}
const settle = () => new Promise((r) => setTimeout(r, 10));

describe("acquireSession", () => {
  it("two holders of one thread share one session and one stream, closed when the last lets go", async () => {
    const { api, watch } = fakeApi();
    const a = acquireSession(api, "howler/f1");
    const b = acquireSession(api, "howler/f1");
    await settle();
    assert.equal(a.session, b.session);
    assert.equal(watch.opened, 1);
    a.release();
    await settle();
    assert.equal(watch.closed, 0);
    b.release();
    await settle();
    assert.equal(watch.closed, 1);
  });

  it("opens a fresh stream when a thread is acquired again after every holder left", async () => {
    const { api, watch } = fakeApi();
    const a = acquireSession(api, "howler/f1");
    await settle();
    a.release();
    await settle();
    const b = acquireSession(api, "howler/f1");
    await settle();
    assert.equal(watch.opened, 2);
    b.release();
    await settle();
  });

  it("keeps different threads on different sessions", async () => {
    const { api } = fakeApi();
    const a = acquireSession(api, "howler/f1");
    const b = acquireSession(api, "howler/f2");
    assert.notEqual(a.session, b.session);
    a.release();
    b.release();
    await settle();
  });
});

describe("released sessions stay cached", () => {
  const msg = (id: string) => ({ id, role: "user", text: id, at: "" });
  function cachingApi(opens: Array<string | undefined>, getCalls: { n: number }) {
    return {
      snapshotFirst: true,
      getThread: async () => {
        getCalls.n += 1;
        return detail;
      },
      watchThread: async function* (_id: string, o?: { cursor?: string; signal?: AbortSignal; onCursor?: (c: string) => void; onState?: (s: "live") => void }) {
        opens.push(o?.cursor);
        o?.onState?.("live");
        if (o?.cursor === undefined) {
          o?.onCursor?.("b1:5");
          yield { type: "snapshot", thread: { ...detail, messages: [msg("m1")] } };
        } else {
          yield { type: "message", message: msg("m1") }; // replay overlapping the cache
          yield { type: "message", message: msg("m2") };
        }
        await new Promise<void>((r) => {
          if (o?.signal?.aborted) return r();
          o?.signal?.addEventListener("abort", () => r());
        });
      },
    };
  }

  it("a revisit shows the cached chat at once and resumes from the saved cursor without duplicating replayed messages", async () => {
    const opens: Array<string | undefined> = [];
    const calls = { n: 0 };
    const api = cachingApi(opens, calls) as never;
    const a = acquireSession(api, "howler/c1");
    await settle();
    a.release();
    const b = acquireSession(api, "howler/c1");
    assert.equal(b.session, a.session);
    assert.deepEqual(
      b.session.getSnapshot().messages.map((m) => m.id),
      ["m1"],
    );
    assert.equal(b.session.getSnapshot().thread?.title, "F");
    await settle();
    assert.deepEqual(opens, [undefined, "b1:5"]);
    assert.deepEqual(
      b.session.getSnapshot().messages.map((m) => m.id),
      ["m1", "m2"],
    );
    b.release();
    await settle();
  });

  it("drops the least recently released beyond the cap and never one a view holds", async () => {
    const { api } = fakeApi();
    const held = acquireSession(api, "howler/held");
    const first = acquireSession(api, "howler/x0");
    first.release();
    const kept: Array<ReturnType<typeof acquireSession>> = [];
    for (let i = 1; i <= MAX_CACHED_SESSIONS; i++) {
      const l = acquireSession(api, `howler/x${i}`);
      kept.push(l);
      l.release();
    }
    const again = acquireSession(api, "howler/x0");
    assert.notEqual(again.session, first.session); // evicted: the oldest idle
    assert.equal(acquireSession(api, "howler/held").session, held.session);
    assert.equal(acquireSession(api, `howler/x${MAX_CACHED_SESSIONS}`).session, kept[MAX_CACHED_SESSIONS - 1]!.session); // newest kept
    assert.equal(acquireSession(api, "howler/x2").session, kept[1]!.session);
    await settle();
  });

  it("rapid release then re-acquire (strict-mode double mount) keeps one session and one stream", async () => {
    const { api, watch } = fakeApi();
    const a = acquireSession(api, "howler/r1");
    a.release();
    const b = acquireSession(api, "howler/r1");
    await settle();
    assert.equal(b.session, a.session);
    assert.equal(watch.opened, 2); // the first open was aborted at once; only the second stays
    assert.equal(watch.closed, 1);
    b.release();
    await settle();
  });
});

describe("a resume that goes quiet", () => {
  const msg = (id: string, role = "user", text = id) => ({ id, role, text, at: "" });
  const abortWait = (o?: { signal?: AbortSignal }) =>
    new Promise<void>((r) => {
      if (o?.signal?.aborted) return r();
      o?.signal?.addEventListener("abort", () => r());
    });
  type Opts = { cursor?: string; signal?: AbortSignal; onCursor?: (c: string | undefined) => void; onState?: (s: "live") => void };
  function api(
    opens: Array<string | undefined>,
    resumed: (o: Opts) => AsyncGenerator<unknown>,
    gets: { n: number },
    fresh?: (o: Opts) => AsyncGenerator<unknown>,
  ) {
    let freshOpens = 0;
    return {
      snapshotFirst: true,
      submit: async () => ({ messageId: "u2", disposition: "started" }),
      getThread: async () => {
        gets.n += 1;
        return { ...detail, messages: [msg("m1"), msg("m2")] };
      },
      watchThread: async function* (_id: string, o: Opts = {}) {
        opens.push(o.cursor);
        if (o.cursor === undefined) {
          o.onCursor?.("b1:5");
          if (fresh) {
            yield* fresh(o);
            return;
          }
          freshOpens += 1; // the first open is the old visit; a later one sees what the detail read saw
          yield { type: "snapshot", thread: { ...detail, messages: freshOpens === 1 ? [msg("m1")] : [msg("m1"), msg("m2")] }, upToId: 5 };
          await abortWait(o);
        } else yield* resumed(o);
      },
    } as never;
  }
  const revisit = async (a: never, id: string) => {
    const first = acquireSession(a, id, 20);
    await settle();
    first.release();
    return acquireSession(a, id, 20);
  };

  it("reloads in the background when the resumed stream yields nothing, keeping the chat and the skeleton away", async () => {
    const gets = { n: 0 };
    const opens: Array<string | undefined> = [];
    const a = api(
      opens,
      async function* (o) {
        await abortWait(o);
      },
      gets,
    );
    const b = await revisit(a, "howler/q1");
    assert.deepEqual(
      b.session.getSnapshot().messages.map((m) => m.id),
      ["m1"],
    );
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(gets.n, 1);
    assert.deepEqual(
      b.session.getSnapshot().messages.map((m) => m.id),
      ["m1", "m2"],
    );
    assert.deepEqual(opens, [undefined, "b1:5", undefined]); // visit, resume, then the fallback reopens without the saved cursor
    b.release();
    await settle();
  });

  it("after the fallback detail is shown, a late replayed delta from the resumed stream is ignored and the watch reopens without a cursor", async () => {
    const gets = { n: 0 };
    const opens: Array<string | undefined> = [];
    let late!: () => void;
    const lateGate = new Promise<void>((r) => {
      late = r;
    });
    const a = api(
      opens,
      async function* () {
        await lateGate; // ignores the abort, as a stream with a frame already in flight would
        yield { type: "text-delta", id: 7, turnId: "t1", text: "REPLAYED" };
      },
      gets,
    );
    const b = await revisit(a, "howler/q5");
    await new Promise((r) => setTimeout(r, 80)); // the 20 ms fallback applied the detail holding m2
    late();
    await settle();
    assert.deepEqual(
      b.session.getSnapshot().messages.map((m) => m.id),
      ["m1", "m2"],
    );
    assert.equal(JSON.stringify(b.session.getSnapshot()).includes("REPLAYED"), false);
    assert.deepEqual(opens.slice(-2), ["b1:5", undefined]);
    assert.equal(gets.n, 1);
    b.release();
    await settle();
  });

  it("reloads when the resumed stream errors before its first frame", async () => {
    const gets = { n: 0 };
    const a = api(
      [],
      async function* () {
        throw new Error("boom");
      },
      gets,
    );
    const b = await revisit(a, "howler/q2");
    await settle();
    assert.equal(gets.n, 1);
    assert.deepEqual(
      b.session.getSnapshot().messages.map((m) => m.id),
      ["m1", "m2"],
    );
    b.release();
    await settle();
  });

  it("does not reload when the resumed stream delivers a frame in time", async () => {
    const gets = { n: 0 };
    const a = api(
      [],
      async function* (o) {
        yield { type: "message", id: 9, message: msg("m3") };
        await abortWait(o);
      },
      gets,
    );
    const b = await revisit(a, "howler/q3");
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(gets.n, 0);
    b.release();
    await settle();
  });

  it("replays a streaming partial message and a pending echo without doubling either", async () => {
    const gets = { n: 0 };
    const fresh = async function* (o: Opts) {
      yield { type: "snapshot", thread: { ...detail, messages: [msg("m1")] }, upToId: 5, inFlight: { turnId: "t1", text: "Hel" } };
      yield { type: "text-delta", id: 6, turnId: "t1", text: "lo" };
      await abortWait(o);
    };
    const opens: Array<string | undefined> = [];
    const a = api(
      opens,
      async function* (o) {
        yield { type: "text-delta", id: 6, turnId: "t1", text: "lo" }; // overlap: already applied
        yield { type: "text-delta", id: 7, turnId: "t1", text: "!" };
        yield { type: "message", id: 8, message: msg("u2", "user", "hi there") };
        await abortWait(o);
      },
      gets,
      fresh,
    );
    const first = acquireSession(a, "howler/q4", 20);
    await settle();
    void first.session.send({ text: "hi there" });
    await settle();
    first.release();
    const b = acquireSession(a, "howler/q4", 20);
    await settle();
    const snap = b.session.getSnapshot();
    assert.deepEqual(
      snap.messages.filter((m) => m.role === "assistant").flatMap((m) => m.parts.map((p) => (p as { text?: string }).text).filter(Boolean)),
      ["Hello!"],
    );
    assert.equal(snap.messages.filter((m) => m.id === "u2").length, 1);
    b.release();
    await settle();
  });
});

describe("a session's stream", () => {
  it("states what it holds when it is reopened, so the server can send only the rest", async () => {
    const asked: (string | undefined)[] = [];
    const message = { id: "entry-1", role: "user", text: "hi", at: "2026-12-03T09:00:00.000Z" };
    const api = {
      snapshotFirst: true,
      getThread: async () => detail,
      watchThread: async function* (_id: string, o: { since?: () => string | undefined }) {
        asked.push(o.since?.());
        yield { type: "snapshot", id: 2, upToId: 2, thread: { ...detail, messages: [message] } };
      },
    } as never;
    for (let i = 0; i < 2; i++) {
      const lease = acquireSession(api, "howler/since");
      await settle();
      lease.release();
    }
    assert.deepEqual(asked, [undefined, "entry-1"]);
  });
});
