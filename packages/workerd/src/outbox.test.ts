/** The single machine outbox on the F1c item: order across lanes, id = Idempotency-Key, legacy migration, never settings or secrets, conflict set-aside, transient stop and backoff. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Outbox, OutboxError, flushOutbox, httpOutboxSender, idempotencyKeyOf, type OutboxItem } from "./outbox.js";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "outbox-item-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const E = "abcd1234.3";
/** A valid contract item of each type (each type keeps to its own route family). */
const put = (ob: Outbox, type: OutboxItem["type"], id: string, extra: { ifMatch?: string; path?: string } = {}) => {
  switch (type) {
    case "work":
      return ob.enqueue({ type, wolf: "alpha", method: "PATCH", path: extra.path ?? `/v1/work/${id}`, body: { note: id }, ifMatch: extra.ifMatch ?? E }, id);
    case "record":
      return ob.enqueue({ type, wolf: "alpha", method: "POST", path: `/v1/work/${id}/record`, body: { lines: [{ kind: "decision", text: id }] }, ifMatch: extra.ifMatch ?? E }, id);
    case "activity":
      return ob.enqueue({ type, wolf: "alpha", method: "POST", path: "/v1/activity", body: { id } }, id);
    case "contribution":
      return ob.enqueue({ type, wolf: "alpha", method: "POST", path: "/v1/contributions", body: { denTopicId: id } }, id);
  }
};
const fileOf = (n: number, seq: number, id: string) => `${String(n).padStart(15, "0")}-${String(seq).padStart(6, "0")}-${id}.json`;
const legacyContribution = (id: string) => JSON.stringify({ id, wolf: "alpha", contribution: { denTopicId: "t" }, queuedAt: "2026-11-01T00:00:00.000Z" });
/** The F4 widened item as it sits on disk today, with the legacy hub paths. */
const legacyItem = (o: Record<string, unknown>) => JSON.stringify({ order: "ignored", wolf: "alpha", method: "PATCH", queuedAt: "2026-11-01T00:00:00.000Z", ...o });

describe("machine outbox", () => {
  it("lists items of every type in enqueue order, also after a reload and a clock step back", () => {
    const dir = tmp();
    const ob = new Outbox(dir);
    const realNow = Date.now;
    try {
      put(ob, "work", "w1");
      put(ob, "contribution", "c1");
      Date.now = () => realNow() - 60_000; // clock steps back: order must still be total
      put(ob, "activity", "a1");
      put(ob, "record", "r1");
    } finally {
      Date.now = realNow;
    }
    const again = new Outbox(dir);
    put(again, "work", "w2");
    expect(again.list().map((i) => i.id)).toEqual(["w1", "c1", "a1", "r1", "w2"]);
    expect(again.list().map((i) => i.type)).toEqual(["work", "contribution", "activity", "record", "work"]);
    expect(again.list().map((i) => i.seq)).toEqual([0, 1, 2, 3, 4]);
  });

  it("keeps the order past 999999 items in one millisecond", () => {
    const dir = tmp();
    const future = Date.now() + 10_000_000;
    writeFileSync(join(dir, fileOf(future, 999_999, "x1")), JSON.stringify({ id: "x1", type: "activity", enqueuedAt: "2026-11-01T00:00:00.000Z", seq: 7, method: "POST", path: "/v1/activity", body: {} }));
    const ob = new Outbox(dir);
    const next = put(ob, "activity", "x2");
    expect(next.seq).toBe(8);
    expect(readdirSync(dir).sort()).toEqual([fileOf(future, 999_999, "x1"), fileOf(future + 1, 0, "x2")]);
    expect(ob.list().map((i) => i.id)).toEqual(["x1", "x2"]);
  });

  it("refuses to re-enqueue an id with a different body or type, and returns the queued item for the same one", () => {
    const ob = new Outbox(tmp());
    const first = put(ob, "work", "w1");
    expect(put(ob, "work", "w1")).toEqual(first);
    expect(() => ob.enqueue({ type: "work", wolf: "alpha", method: "PATCH", path: "/v1/work/w1", body: { other: 1 }, ifMatch: E }, "w1")).toThrow(OutboxError);
    expect(() => put(ob, "record", "w1")).toThrow(OutboxError);
    expect(ob.list()).toEqual([first]);
  });

  it("refuses settings and secrets, and any write outside its type's own routes: nothing is queued", () => {
    const dir = tmp();
    const ob = new Outbox(dir);
    const refuses = (e: unknown) => expect(() => ob.enqueue(e as Parameters<Outbox["enqueue"]>[0], "s1")).toThrow(expect.objectContaining({ code: "refused" }));
    refuses({ type: "settings", method: "PUT", path: "/v1/settings", body: { budget: 1 } }); // no such type
    refuses({ type: "secret", method: "PUT", path: "/v1/keys/alpha", body: { key: "x" } });
    refuses({ type: "work", method: "PUT", path: "/v1/settings", body: {}, ifMatch: E }); // a work item cannot carry a settings route
    refuses({ type: "work", method: "PATCH", path: "/v1/keys/alpha", body: {}, ifMatch: E });
    refuses({ type: "activity", method: "PUT", path: "/v1/pack", body: {} });
    expect(ob.size).toBe(0);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("the id is the Idempotency-Key, kept with If-Match across failed attempts and a restart", async () => {
    const dir = tmp();
    const ob = new Outbox(dir);
    put(ob, "work", "w1", { ifMatch: "abcd1234.7" });
    const seen: Array<[string, string | undefined]> = [];
    const down = async (i: OutboxItem) => {
      seen.push([idempotencyKeyOf(i), i.ifMatch]);
      return { status: 503 };
    };
    let t = Date.now();
    await flushOutbox(ob, down, { now: () => t });
    t += 3_600_000;
    await flushOutbox(new Outbox(dir), down, { now: () => t });
    expect(seen).toEqual([["w1", "abcd1234.7"], ["w1", "abcd1234.7"]]);
  });

  it("replays each type once, in enqueue order, to the route the hub serves today (outbox-routes.ts) with Idempotency-Key and If-Match; a lost ack and a second pass apply nothing twice", async () => {
    const dir = tmp();
    const ob = new Outbox(dir);
    put(ob, "work", "w1");
    put(ob, "record", "r1");
    put(ob, "activity", "a1");
    put(ob, "contribution", "c1");
    // A hub stand-in at the network boundary: it applies a key once and answers a repeat with the first answer.
    const applied: Array<[string, string, string, string | null]> = [];
    const seen = new Set<string>();
    let dropAck = true;
    const fetchStub = (async (url: string, init: RequestInit) => {
      const h = new Headers(init.headers);
      const key = h.get("Idempotency-Key")!;
      if (!seen.has(key)) {
        seen.add(key);
        applied.push([key, `${init.method} ${new URL(url).pathname}`, h.get("Wolfpack-Replay") ?? "", h.get("If-Match")]);
      }
      if (key === "r1" && dropAck) {
        dropAck = false;
        throw new Error("connection reset after apply"); // the hub applied it; the machine never heard
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;
    const send = httpOutboxSender({ hubUrl: "http://hub.test/", token: "t", fetch: fetchStub });
    const types = ["work", "record", "activity", "contribution"] as const;
    let t = Date.now();
    const first = await flushOutbox(ob, send, { now: () => t, types });
    expect(first.blocked).toMatchObject({ id: "r1", lastError: "connection reset after apply" });
    t += 600_000;
    expect(await flushOutbox(ob, send, { now: () => t, types })).toEqual({ done: 3 });
    expect(await flushOutbox(ob, send, { now: () => t, types })).toEqual({ done: 0 });
    expect(ob.list()).toEqual([]);
    expect(applied).toEqual([
      ["w1", "PATCH /v1/work/w1", "1", E],
      ["r1", "POST /v1/work/r1/record", "1", E],
      ["a1", "POST /v1/activity", "1", null],
      ["c1", "POST /v1/contributions", "1", null],
    ]);
  });

  it("migrates a legacy contribution file in place; a reload reads it in the contract shape at the same position", () => {
    const dir = tmp();
    writeFileSync(join(dir, fileOf(1_700_000_000_000, 0, "old1")), legacyContribution("old1"));
    const ob = new Outbox(dir);
    put(ob, "work", "w1");
    expect(ob.list()[0]).toEqual({ id: "old1", type: "contribution", wolf: "alpha", method: "POST", path: "/v1/contributions", body: { denTopicId: "t" }, enqueuedAt: "2026-11-01T00:00:00.000Z", seq: 0 });
    const reloaded = new Outbox(dir);
    expect(reloaded.list().map((i) => i.id)).toEqual(["old1", "w1"]);
    expect(reloaded.list()[0]).toEqual(ob.list()[0]);
  });

  it("migrates the F4 widened items: legacy paths move to /v1, a Record PATCH becomes the record route, the old idempotency key becomes the id, bookkeeping stays", () => {
    const dir = tmp();
    const at = 1_700_000_000_000;
    writeFileSync(join(dir, fileOf(at, 0, "w1")), legacyItem({ id: "w1", type: "work", path: "/v1/workapi/work/A", body: { note: "n" }, ifMatch: E, idempotencyKey: "w1", attempts: 2, lastError: "http 503", nextAttemptAt: "2026-11-01T00:05:00.000Z" }));
    writeFileSync(join(dir, fileOf(at, 1, "r1")), legacyItem({ id: "r1", type: "record", path: "/work/B", body: { op: "recordAppend", lines: [{ kind: "decision", text: "d" }] }, ifMatch: E, idempotencyKey: "r1" }));
    writeFileSync(join(dir, fileOf(at, 2, "a1")), legacyItem({ id: "a1", type: "activity", method: "POST", path: "/activity", body: { n: 1 }, idempotencyKey: "a1" }));
    writeFileSync(join(dir, fileOf(at, 3, "c1")), legacyItem({ id: "c1", type: "contribution", method: "POST", path: "/contributions", body: { denTopicId: "t" }, idempotencyKey: "custom-key" }));
    const ob = new Outbox(dir);
    expect(ob.list().map((i) => [i.seq, i.id, i.type, i.method, i.path, i.ifMatch])).toEqual([
      [0, "w1", "work", "PATCH", "/v1/work/A", E],
      [1, "r1", "record", "POST", "/v1/work/B/record", E],
      [2, "a1", "activity", "POST", "/v1/activity", undefined],
      [3, "custom-key", "contribution", "POST", "/v1/contributions", undefined], // the key the hub may already know is now the id
    ]);
    expect(ob.list()[0]).toMatchObject({ attempts: 2, lastError: "http 503", nextAttemptAt: "2026-11-01T00:05:00.000Z" });
    expect(ob.list()[1]!.body).toEqual({ lines: [{ kind: "decision", text: "d" }] });
    expect(readdirSync(dir).sort()).toEqual([fileOf(at, 0, "w1"), fileOf(at, 1, "r1"), fileOf(at, 2, "a1"), fileOf(at, 3, "custom-key")]);
    expect(new Outbox(dir).list()).toEqual(ob.list()); // a second load reads the migrated files as they are
  });

  it("a legacy file that has no faithful F1c shape moves to legacy/ untouched instead of being dropped", () => {
    const dir = tmp();
    const name = fileOf(1_700_000_000_000, 0, "g1");
    const raw = legacyItem({ id: "g1", type: "record", path: "/work/B", body: { op: "recordAppend", lines: [], group: "Decisions" }, ifMatch: E, idempotencyKey: "g1" }); // a `group` has no v1 home
    writeFileSync(join(dir, name), raw);
    expect(new Outbox(dir).list()).toEqual([]);
    expect(readFileSync(join(dir, "legacy", name), "utf8")).toBe(raw);
    expect(existsSync(join(dir, name))).toBe(false);
  });

  it("migrates a held legacy item under conflicts/ in place and keeps the hub's answer", () => {
    const dir = tmp();
    const name = fileOf(1_700_000_000_000, 0, "w1");
    const response = { status: 409, body: { code: "conflict", details: { requestId: "q1", status: "pending" } } };
    const cdir = join(dir, "conflicts");
    mkdirSync(cdir); // as a pre-F12 outbox left it
    writeFileSync(join(cdir, name), legacyItem({ id: "w1", type: "work", path: "/v1/workapi/work/A", body: { note: "n" }, ifMatch: E, idempotencyKey: "w1", held: { requestId: "q1" }, conflictedAt: "2026-11-02T00:00:00.000Z", response }));
    const ob = new Outbox(dir);
    expect(ob.held().map((h) => [h.item.id, h.item.path, h.item.held])).toEqual([["w1", "/v1/work/A", { requestId: "q1" }]]);
    expect(JSON.parse(readFileSync(join(cdir, name), "utf8"))).toMatchObject({ response, conflictedAt: "2026-11-02T00:00:00.000Z", type: "work" });
  });

  it("leaves a legacy file whose id differs from its file name untouched and does not queue it", () => {
    const dir = tmp();
    const name = fileOf(1_700_000_000_000, 0, "name-id");
    writeFileSync(join(dir, name), legacyContribution("other-id"));
    const ob = new Outbox(dir);
    expect(ob.list()).toEqual([]);
    expect(readFileSync(join(dir, name), "utf8")).toBe(legacyContribution("other-id"));
  });

  it("sets a 409/412 item aside with the hub's answer and keeps replaying the rest", async () => {
    const dir = tmp();
    const ob = new Outbox(dir);
    put(ob, "work", "w1");
    put(ob, "record", "r1");
    put(ob, "activity", "a1");
    const sent: string[] = [];
    const conflicts: string[] = [];
    const r = await flushOutbox(
      ob,
      async (i) => {
        sent.push(i.id);
        return i.id === "r1" ? { status: 412, body: { error: "precondition_failed" } } : { status: 200 };
      },
      { onConflict: (i, res) => conflicts.push(`${i.id}:${res.status}`) },
    );
    expect(sent).toEqual(["w1", "r1", "a1"]);
    expect(r).toEqual({ done: 3 });
    expect(conflicts).toEqual(["r1:412"]);
    expect(ob.list()).toEqual([]);
    const files = readdirSync(join(dir, "conflicts"));
    expect(files).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(dir, "conflicts", files[0]!), "utf8"))).toMatchObject({ id: "r1", response: { status: 412, body: { error: "precondition_failed" } } });
  });

  it("moves a terminal 4xx item to rejected/ and keeps replaying the rest", async () => {
    const dir = tmp();
    const ob = new Outbox(dir);
    put(ob, "work", "w1");
    put(ob, "record", "r1");
    const rejected: string[] = [];
    const r = await flushOutbox(ob, async (i) => (i.id === "w1" ? { status: 422, body: { error: "invalid" } } : { status: 200 }), { onRejected: (i, res) => rejected.push(`${i.id}:${res.status}`) });
    expect(r).toEqual({ done: 2 });
    expect(rejected).toEqual(["w1:422"]);
    expect(ob.list()).toEqual([]);
    expect(readdirSync(join(dir, "rejected"))).toHaveLength(1);
  });

  it("treats 408, 429 and 503 and a thrown error as transient: the pass stops and later items wait", async () => {
    for (const fail of [408, 429, 503, "throw"] as const) {
      const ob = new Outbox(tmp());
      put(ob, "work", "w1");
      put(ob, "record", "r1");
      const sent: string[] = [];
      const r = await flushOutbox(ob, async (i) => {
        sent.push(i.id);
        if (fail === "throw") throw new Error("socket hang up");
        return { status: fail };
      });
      expect(sent).toEqual(["w1"]);
      expect(r.done).toBe(0);
      expect(r.blocked?.id).toBe("w1");
      expect(ob.list().map((i) => i.id)).toEqual(["w1", "r1"]);
    }
  });

  it("resumes in order after a transient error, and records attempts, lastError and a capped exponential nextAttemptAt", async () => {
    const dir = tmp();
    const ob = new Outbox(dir);
    put(ob, "work", "w1");
    put(ob, "record", "r1");
    const sent: string[] = [];
    let fail = true;
    let t = 1_800_000_000_000;
    const send = async (i: OutboxItem) => {
      sent.push(i.id);
      return { status: i.id === "w1" && fail ? 503 : 200 };
    };
    const opts = { now: () => t };

    const first = await flushOutbox(ob, send, opts);
    expect(first.blocked).toMatchObject({ id: "w1", attempts: 1, lastError: "http 503", nextAttemptAt: new Date(t + 1000).toISOString() });
    // before nextAttemptAt: strict order, nothing is sent, still reported blocked on the same id
    t += 500;
    const waiting = await flushOutbox(ob, send, opts);
    expect(waiting.blocked?.id).toBe("w1");
    expect(sent).toEqual(["w1"]);
    // the backoff is on disk: a reload sees it
    expect(new Outbox(dir).list()[0]).toMatchObject({ attempts: 1, lastError: "http 503" });

    t += 600;
    const second = await flushOutbox(ob, send, opts);
    expect(second.blocked).toMatchObject({ attempts: 2, nextAttemptAt: new Date(t + 2000).toISOString() });
    for (let n = 0; n < 12; n++) {
      t += 400_000;
      await flushOutbox(ob, send, opts);
    }
    t += 400_000;
    const capped = await flushOutbox(ob, send, opts);
    expect(Date.parse(capped.blocked!.nextAttemptAt) - t).toBe(300_000);

    fail = false;
    t += 400_000;
    const done = await flushOutbox(ob, send, opts);
    expect(done).toEqual({ done: 2 });
    expect(sent.slice(-2)).toEqual(["w1", "r1"]);
    expect(ob.list()).toEqual([]);
  });

  it("ends the pass cleanly when the disk refuses the set-aside: the item stays queued with its key", async () => {
    const dir = tmp();
    const ob = new Outbox(dir);
    put(ob, "work", "w1");
    put(ob, "record", "r1");
    writeFileSync(join(dir, "conflicts"), "a file where the directory should be");
    const r = await flushOutbox(ob, async () => ({ status: 409, body: {} }));
    expect(r.done).toBe(0);
    expect(r.blocked).toMatchObject({ id: "w1" });
    expect(r.blocked!.lastError).toMatch(/disk/);
    expect(ob.list().map((i) => idempotencyKeyOf(i))).toEqual(["w1", "r1"]);
  });
});

describe("held conflict items (work-wolfpack-QH2OaKS)", () => {
  const pending = { status: 412, body: { code: "precondition_failed", details: { requestId: "req-1", status: "pending" } } };
  /** A write the hub answered with a pending card: set aside under conflicts/ at clock `t`. */
  const held = async (ob: Outbox, t: number) => {
    put(ob, "work", "w1", { ifMatch: "abcd1234.1" });
    await flushOutbox(ob, async () => pending, { now: () => t });
  };

  it("re-sends a held item with the same key and body on a later pass, not before its backoff, and keeps it while the card is pending", async () => {
    const ob = new Outbox(tmp());
    let t = 1_700_000_000_000;
    await held(ob, t);
    const seen: Array<[string, string | undefined, unknown]> = [];
    const send = async (i: OutboxItem) => {
      seen.push([idempotencyKeyOf(i), i.ifMatch, i.body]);
      return pending;
    };
    await flushOutbox(ob, send, { now: () => t }); // too early: nothing is sent
    expect(seen).toEqual([]);
    t += 2_000;
    await flushOutbox(ob, send, { now: () => t });
    expect(seen).toEqual([["w1", "abcd1234.1", { note: "w1" }]]);
    await flushOutbox(ob, send, { now: () => t }); // backed off again
    expect(seen).toHaveLength(1);
    expect(readdirSync(join(ob.dir, "conflicts"))).toHaveLength(1);
  });

  // test-change: the accepted/rejected settle tests moved to outbox.conflict.test.ts (real hub); only backoff and transient stay here.
  it("a transient failure keeps a held item held, with a longer backoff", async () => {
    const ob = new Outbox(tmp());
    let t = 1_700_000_000_000;
    await held(ob, t);
    t += 2_000;
    await flushOutbox(ob, async () => ({ status: 503 }), { now: () => t });
    expect(readdirSync(join(ob.dir, "conflicts"))).toHaveLength(1);
    expect(ob.held()[0]!.item.nextAttemptAt).toBe(new Date(t + 2_000).toISOString());
  });

  it("a 409 that is not a pending card is parked once and never re-sent", async () => {
    const ob = new Outbox(tmp());
    let t = 1_700_000_000_000;
    put(ob, "work", "w1");
    await flushOutbox(ob, async () => ({ status: 409, body: { code: "conflict", details: { etag: "abcd1234.2" } } }), { now: () => t });
    expect(readdirSync(join(ob.dir, "conflicts"))).toHaveLength(1);
    const sent: string[] = [];
    t += 600_000;
    await flushOutbox(ob, async (i) => (sent.push(i.id), { status: 200 }), { now: () => t });
    expect(sent).toEqual([]);
    expect(readdirSync(join(ob.dir, "conflicts"))).toHaveLength(1);
  });

  it("a later write to the same item waits behind its held conflict; writes to other items go on", async () => {
    const ob = new Outbox(tmp());
    const t = 1_700_000_000_000;
    put(ob, "work", "a1", { path: "/v1/work/A" });
    await flushOutbox(ob, async () => pending, { now: () => t });
    put(ob, "work", "a2", { path: "/v1/work/A" });
    put(ob, "work", "b1", { path: "/v1/work/B" });
    const sent: string[] = [];
    const r = await flushOutbox(ob, async (i) => (sent.push(i.id), { status: 200 }), { now: () => t }); // a1 not yet due
    expect(sent).toEqual(["b1"]);
    expect(ob.list().map((i) => i.id)).toEqual(["a2"]);
    expect(r.blocked).toBeUndefined();
  });
});
