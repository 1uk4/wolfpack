/** The single machine outbox: order across lanes, stable Idempotency-Key, legacy migration, conflict set-aside, transient stop and backoff. */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Outbox, OutboxError, flushOutbox, type OutboxItem } from "./outbox.js";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "outbox-item-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const put = (ob: Outbox, type: OutboxItem["type"], id: string, extra: { ifMatch?: string } = {}) =>
  ob.enqueue({ type, wolf: "alpha", method: "POST", path: `/${type}`, body: { id }, ...extra }, id);
const ok = async () => ({ status: 200 });
const fileOf = (n: number, seq: number, id: string) => `${String(n).padStart(15, "0")}-${String(seq).padStart(6, "0")}-${id}.json`;
const legacy = (id: string) => JSON.stringify({ id, wolf: "alpha", contribution: { topic: "t" }, queuedAt: "2026-11-01T00:00:00.000Z" });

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
  });

  it("stays ordered past 999999 items in one millisecond, and queuedAt is the real clock", () => {
    const dir = tmp();
    const future = Date.now() + 10_000_000;
    writeFileSync(join(dir, fileOf(future, 999_999, "x1")), JSON.stringify({ id: "x1", type: "work", order: "ignored", wolf: "alpha", method: "POST", path: "/work", body: {}, idempotencyKey: "x1", queuedAt: "2026-11-01T00:00:00.000Z" }));
    const ob = new Outbox(dir);
    const before = Date.now();
    const next = put(ob, "work", "x2");
    expect(next.order).toBe(`${String(future + 1).padStart(13, "0")}-000000`);
    expect(ob.list().map((i) => i.id)).toEqual(["x1", "x2"]);
    expect(Date.parse(next.queuedAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(next.queuedAt)).toBeLessThan(future);
  });

  it("refuses to re-enqueue an id with a different body or type, and returns the queued item for the same one", () => {
    const ob = new Outbox(tmp());
    const first = put(ob, "work", "w1");
    expect(put(ob, "work", "w1")).toEqual(first);
    expect(() => ob.enqueue({ type: "work", wolf: "alpha", method: "POST", path: "/work", body: { other: 1 } }, "w1")).toThrow(OutboxError);
    expect(() => put(ob, "record", "w1")).toThrow(OutboxError);
    expect(ob.list()).toEqual([first]);
  });

  it("keeps the same Idempotency-Key and If-Match across failed attempts and a restart", async () => {
    const dir = tmp();
    const ob = new Outbox(dir);
    put(ob, "work", "w1", { ifMatch: '"v3"' });
    const seen: Array<[string, string | undefined]> = [];
    const down = async (i: OutboxItem) => {
      seen.push([i.idempotencyKey, i.ifMatch]);
      return { status: 503 };
    };
    let t = Date.now();
    await flushOutbox(ob, down, { now: () => t });
    t += 3_600_000;
    await flushOutbox(new Outbox(dir), down, { now: () => t });
    expect(seen).toEqual([["w1", '"v3"'], ["w1", '"v3"']]);
  });

  it("migrates a legacy contribution file in place; a reload reads it in the new shape at the same position", () => {
    const dir = tmp();
    writeFileSync(join(dir, fileOf(1_700_000_000_000, 0, "old1")), legacy("old1"));
    const ob = new Outbox(dir);
    put(ob, "work", "w1");
    expect(ob.list()[0]).toMatchObject({ id: "old1", type: "contribution", wolf: "alpha", body: { topic: "t" }, idempotencyKey: "old1", method: "POST", path: "/contributions", order: "1700000000000-000000" });
    const reloaded = new Outbox(dir);
    expect(reloaded.list().map((i) => i.id)).toEqual(["old1", "w1"]);
    expect(reloaded.list()[0]).toEqual(ob.list()[0]);
  });

  it("leaves a legacy file whose id differs from its file name untouched and does not queue it", () => {
    const dir = tmp();
    const name = fileOf(1_700_000_000_000, 0, "name-id");
    writeFileSync(join(dir, name), legacy("other-id"));
    const ob = new Outbox(dir);
    expect(ob.list()).toEqual([]);
    expect(readFileSync(join(dir, name), "utf8")).toBe(legacy("other-id"));
  });

  it("ignores a file whose item shape is invalid (array body, bad method, bad path, bad key)", () => {
    const dir = tmp();
    const base = { type: "work", order: "o", wolf: "alpha", method: "POST", path: "/work", body: {}, queuedAt: "2026-11-01T00:00:00.000Z" };
    const bad: Array<[string, object]> = [
      ["b1", { ...base, id: "b1", body: [1], idempotencyKey: "b1" }],
      ["b2", { ...base, id: "b2", method: "GET", idempotencyKey: "b2" }],
      ["b3", { ...base, id: "b3", path: "work", idempotencyKey: "b3" }],
      ["b4", { ...base, id: "b4", idempotencyKey: "has space" }],
    ];
    bad.forEach(([id, o], n) => writeFileSync(join(dir, fileOf(1_700_000_000_000, n, id)), JSON.stringify(o)));
    expect(new Outbox(dir).list()).toEqual([]);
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
    expect(ob.list().map((i) => [i.id, i.idempotencyKey])).toEqual([["w1", "w1"], ["r1", "r1"]]);
  });
});

describe("held conflict items (work-wolfpack-QH2OaKS)", () => {
  const pending = { status: 409, body: { code: "conflict", details: { requestId: "req-1", status: "pending" } } };
  /** A write the hub answered 409 pending: set aside under conflicts/ at clock `t`. */
  const held = async (ob: Outbox, t: number) => {
    put(ob, "work", "w1", { ifMatch: "1.1" });
    await flushOutbox(ob, async () => pending, { now: () => t });
  };

  it("re-sends a held item with the same key and body on a later pass, not before its backoff, and keeps it while the card is pending", async () => {
    const ob = new Outbox(tmp());
    let t = 1_700_000_000_000;
    await held(ob, t);
    const seen: Array<[string, string | undefined, unknown]> = [];
    const send = async (i: OutboxItem) => {
      seen.push([i.idempotencyKey, i.ifMatch, i.body]);
      return pending;
    };
    await flushOutbox(ob, send, { now: () => t }); // too early: nothing is sent
    expect(seen).toEqual([]);
    t += 2_000;
    await flushOutbox(ob, send, { now: () => t });
    expect(seen).toEqual([["w1", "1.1", { id: "w1" }]]);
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

  it("a 409 that is not a pending card is parked once and never re-sent (also a legacy file without `held`)", async () => {
    const ob = new Outbox(tmp());
    let t = 1_700_000_000_000;
    put(ob, "work", "w1");
    await flushOutbox(ob, async () => ({ status: 409, body: { code: "conflict", details: { etag: "1.2" } } }), { now: () => t });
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
    const at = (id: string, path: string) => ob.enqueue({ type: "work", wolf: "alpha", method: "PATCH", path, body: { id } }, id);
    at("a1", "/work/A");
    await flushOutbox(ob, async () => pending, { now: () => t });
    at("a2", "/work/A");
    at("b1", "/work/B");
    const sent: string[] = [];
    const r = await flushOutbox(ob, async (i) => (sent.push(i.id), { status: 200 }), { now: () => t }); // a1 not yet due
    expect(sent).toEqual(["b1"]);
    expect(ob.list().map((i) => i.id)).toEqual(["a2"]);
    expect(r.blocked).toBeUndefined();
  });
});
