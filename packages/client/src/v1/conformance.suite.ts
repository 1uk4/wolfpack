/**
 * The shared v1 conformance suite (work-wolfpack-EUO9eJS): ONE set of behaviour checks that runs against the real `createV1Client`
 * (over a fake hub) and against `createMockV1Client`. A behaviour both must show is written here once; if the mock drifts from the
 * real client, one of the two runs fails. Not a test file itself: `conformance.test.ts` calls it once per implementation.
 *
 * The harness is the only thing that differs per implementation: it hands out the client and a few levers (queue a failure, script
 * event connections, read counters). Everything the suite asserts goes through the client interface or those levers.
 */
import { describe, expect, it } from "vitest";
import type { V1ErrorCode } from "@wolfpack/protocol";
import { PreconditionFailedError, V1ClientError, VersionMismatchError } from "./errors.js";
import type { V1Api } from "./client.js";

/** One frame of a scripted event connection: an id with an event, or an id alone (a keepalive that only moves the cursor). */
export interface Frame { id: string; event?: Record<string, unknown> }
/** One connection of an event stream: its frames, then a dropped connection or a clean close. */
export interface EventConn { frames: Frame[]; drop?: boolean }

export interface Harness {
  client: V1Api;
  /** True when list routes honour `limit` and `cursor`. Today's hub (behind the transition shim) answers every list in one page. */
  cursors: boolean;
  /** The next request that reaches the hub fails with this code (HTTP status from the v1 table); `retryAfter` is the header in seconds. */
  failNext(f: { code: V1ErrorCode; retryAfter?: number }): void;
  /** How many requests reached the hub (a request rejected locally never does). */
  hubCalls(): number;
  /** Replace the event connections: the n-th connection of `events.stream` gets the n-th script. */
  scriptEvents(conns: EventConn[]): void;
  /** The `Last-Event-ID` each connection was opened with, in order. */
  resumeCursors(): (string | undefined)[];
}

const WORK = { kind: "task", domain: "wolfpack", assignee: "ranger" } as const;
const wc = (n: number, extra: Record<string, unknown> = {}): Frame => ({ id: `b:${n}`, event: { type: "work.changed", id: n, at: "t", itemId: "i", event: "e", ...extra } });

export function conformance(name: string, make: () => Harness): void {
  describe(`v1 client conformance: ${name}`, () => {
    it("lists answer {items, next} and a cursor, when honoured, walks every item once", async () => {
      const h = make();
      for (const title of ["a", "b", "c"]) await h.client.work.create({ body: { ...WORK, title } });
      const wolves = await h.client.wolves.list();
      expect([wolves.items.map((w) => [w.name, w.state]), wolves.next]).toEqual([[["ranger", "online"], ["lu", "online"]], null]);
      const first = await h.client.work.list({ query: { workspace: "wolfpack", limit: 2 } });
      if (!h.cursors) {
        expect(first.items.map((i) => i.title)).toEqual(["a", "b", "c"]);
        expect(first.next).toBeNull();
        return;
      }
      expect(first.items.map((i) => i.title)).toEqual(["a", "b"]);
      expect(first.next).not.toBeNull();
      const second = await h.client.work.list({ query: { workspace: "wolfpack", limit: 2, cursor: first.next! } });
      expect(second.items.map((i) => i.title)).toEqual(["c"]);
      expect(second.next).toBeNull();
    });

    it("a write retried with the same idempotency key makes one item; a failed write names its key and the retry succeeds", async () => {
      const h = make();
      const a = await h.client.work.create({ body: { ...WORK, title: "once" } }, { idempotencyKey: "k-1" });
      const b = await h.client.work.create({ body: { ...WORK, title: "once" } }, { idempotencyKey: "k-1" });
      expect(b.item.id).toBe(a.item.id);
      expect((await h.client.work.list({ query: { workspace: "wolfpack" } })).items).toHaveLength(1);

      h.failNext({ code: "rate_limited", retryAfter: 3 });
      const err = await h.client.work.create({ body: { ...WORK, title: "twice" } }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(V1ClientError);
      const key = (err as V1ClientError).idempotencyKey;
      expect(typeof key).toBe("string");
      const retried = await h.client.work.create({ body: { ...WORK, title: "twice" } }, { idempotencyKey: key! });
      const again = await h.client.work.create({ body: { ...WORK, title: "twice" } }, { idempotencyKey: key! });
      expect(again.item.id).toBe(retried.item.id);
      expect((await h.client.work.list({ query: { workspace: "wolfpack" } })).items.map((i) => i.title)).toEqual(["once", "twice"]);
    });

    it("a stale If-Match is a PreconditionFailedError carrying the current etag; the current one writes", async () => {
      const h = make();
      const { item } = await h.client.work.create({ body: { ...WORK, title: "t" } });
      const etag = String(item.etag);
      const edited = await h.client.work.update({ path: { id: item.id }, body: { title: "t2" } }, { ifMatch: etag });
      expect(edited.item.title).toBe("t2");
      const err = await h.client.work.update({ path: { id: item.id }, body: { title: "t3" } }, { ifMatch: etag }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PreconditionFailedError);
      expect(err).toMatchObject({ code: "precondition_failed", status: 412, details: { etag: String(edited.item.etag) } });
      expect((err as V1ClientError).retryable).toBe(false);
    });

    it("hub failures are typed: 426 is a VersionMismatchError, 429 is retryable with Retry-After, 503 is retryable, 404 is not", async () => {
      const h = make();
      h.failNext({ code: "version_mismatch" });
      const old = await h.client.wolves.list().catch((e: unknown) => e);
      expect(old).toBeInstanceOf(VersionMismatchError);
      expect(old).toMatchObject({ code: "version_mismatch", status: 426, retryable: false });

      h.failNext({ code: "rate_limited", retryAfter: 7 });
      const slow = (await h.client.wolves.list().catch((e: unknown) => e)) as V1ClientError;
      expect(slow).toMatchObject({ code: "rate_limited", status: 429, retryable: true, retryAfterSeconds: 7 });

      h.failNext({ code: "machine_offline" });
      expect(await h.client.wolves.list().catch((e: unknown) => e)).toMatchObject({ code: "machine_offline", retryable: true });
      h.failNext({ code: "not_found" });
      expect(await h.client.wolves.list().catch((e: unknown) => e)).toMatchObject({ code: "not_found", retryable: false });
    });

    it("a request that breaks the route schema is invalid_local and never reaches the hub", async () => {
      const h = make();
      const err = await h.client.identity.pair({ body: { nope: 1 } as never }).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: "invalid_local" });
      expect((err as V1ClientError).status).toBeUndefined();
      expect(h.hubCalls()).toBe(0);
    });

    it("routes today's hub does not serve are unavailable, naming the owner feature, without reaching the hub", async () => {
      const h = make();
      const cases: [() => Promise<unknown>, string][] = [
        [() => h.client.machines.delete({ path: { id: "m1" } }), "F12"],
      ];
      for (const [call, owner] of cases) await expect(call()).rejects.toMatchObject({ code: "unavailable", details: { owner } });
      expect(h.hubCalls()).toBe(0);
    });

    it("threads: create, list by wolf and get answer the summary", async () => {
      const h = make();
      const t = await h.client.threads.create({ body: { kind: "feature", wolf: "ranger", workItemId: "w1" } });
      expect(t).toMatchObject({ wolf: "ranger", kind: "feature", boundWorkItem: "w1" });
      expect((await h.client.threads.list({ query: { wolf: "ranger" } })).items.map((x) => x.id)).toEqual([t.id]);
      // The hub serves GET /v1/threads natively (F15): no `wolf` lists every wolf's threads, and its `unavailable` list (wolves it could not ask) is not part of the page.
      expect((await h.client.threads.list()).items.map((x) => x.id)).toEqual([t.id]);
      // The detail is the whole thread (messages), not the summary, and `limit` reaches the hub.
      expect(await h.client.threads.get({ path: { id: t.id }, query: { limit: 5 } })).toEqual({ ...t, messages: [], busy: false, lastEventId: 0 });
    });

    it("events resume after a drop with the last cursor; an id-only keepalive moves the cursor and is not yielded", async () => {
      const h = make();
      h.scriptEvents([
        { frames: [wc(1), { id: "b:7" }], drop: true },
        { frames: [wc(8)] },
      ]);
      const ctl = new AbortController();
      const got: unknown[] = [];
      for await (const e of h.client.events.stream(undefined, { signal: ctl.signal })) {
        got.push((e as { id: number }).id);
        if (got.length === 2) ctl.abort();
      }
      expect(got).toEqual([1, 8]);
      expect(h.resumeCursors().slice(0, 2)).toEqual([undefined, "b:7"]);
    });

    it("events apply the types and workspace filters but always surface resync", async () => {
      const h = make();
      h.scriptEvents([{ frames: [
        wc(1, { domain: "a" }), wc(2, { domain: "b" }),
        { id: "b:3", event: { type: "kb.changed", id: 3, at: "t", domain: "a" } },
        { id: "b:9", event: { type: "resync", id: 9, at: "t" } },
      ] }]);
      const ctl = new AbortController();
      const types: string[] = [];
      for await (const e of h.client.events.stream({ query: { types: "work.*", workspace: "a" } }, { signal: ctl.signal })) {
        types.push((e as { type: string }).type);
        if (types.length === 2) ctl.abort();
      }
      expect(types).toEqual(["work.changed", "resync"]);
    });
  });
}
