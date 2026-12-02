import { describe, expect, it } from "vitest";
import { PreconditionFailedError, V1ClientError, VersionMismatchError, createV1Client, isV1Error } from "../index.js";

// Plain stand-ins for Response (browser-safety runs without Node globals).
interface Sent { url: string; method: string; headers: Record<string, string>; body?: string }
type Answer = [number, unknown, Record<string, string>?];
function answers(...a: Answer[]): { fetch: typeof fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const f = (async (input: unknown, init?: RequestInit) => {
    const [status, body, headers = {}] = a[Math.min(sent.length, a.length - 1)]!;
    sent.push({ url: String(input), method: init?.method ?? "GET", headers: init?.headers as Record<string, string>, ...(init?.body ? { body: String(init.body) } : {}) });
    return { ok: status < 300, status, headers: { get: (k: string) => headers[k.toLowerCase()] ?? null }, json: async () => body } as unknown as Response;
  }) as unknown as typeof fetch;
  return { fetch: f, sent };
}
const mk = (s: { fetch: typeof fetch }) => createV1Client({ baseUrl: "http://hub", token: "t", fetch: s.fetch });
const env = (code: string, details?: Record<string, unknown>) => ({ error: { code, message: `m-${code}`, requestId: "r-9", ...(details ? { details } : {}) } });
const fail = (p: Promise<unknown>) => p.then(() => { throw new Error("did not reject"); }, (e: unknown) => e as V1ClientError);
const getWolf = (...a: Answer[]) => fail(mk(answers(...a)).wolves.get({ path: { name: "hal" } }));

describe("typed errors", () => {
  it("every v1 code family keeps code, message, details, requestId and status", async () => {
    for (const [status, code] of [[400, "invalid_request"], [401, "unauthenticated"], [403, "gate_required"], [404, "not_found"], [409, "assignee_busy"], [422, "not_ready"], [429, "rate_limited"], [503, "machine_offline"], [504, "machine_timeout"]] as const) {
      const e = await getWolf([status, env(code, { x: 1 })]);
      expect(e).toBeInstanceOf(V1ClientError);
      expect(e).toMatchObject({ code, message: `m-${code}`, details: { x: 1 }, requestId: "r-9", status });
    }
  });

  it("a legacy body maps through the compat table; requestId comes from X-Request-Id or is undefined", async () => {
    expect(await getWolf([401, { code: "unauthorized", message: "no" }])).toMatchObject({ code: "unauthenticated", requestId: undefined });
    expect(await getWolf([409, { code: "not_ready", message: "n" }, { "x-request-id": "hdr-1" }])).toMatchObject({ code: "not_ready", requestId: "hdr-1" });
    expect(await getWolf([409, { code: "conflict", message: "stale", details: { etag: "W/2" } }])).toBeInstanceOf(PreconditionFailedError);
    expect(await getWolf([409, { code: "conflict", message: "claimed" }])).toMatchObject({ code: "conflict" });
  });

  it("a stale If-Match (412) and a version mismatch (426) are different catchable errors", async () => {
    const stale = await getWolf([412, env("precondition_failed", { etag: "W/3" })]);
    const old = await getWolf([426, env("version_mismatch", { supported: 1 })]);
    expect(stale).toBeInstanceOf(PreconditionFailedError);
    expect(stale).not.toBeInstanceOf(VersionMismatchError);
    expect(old).toBeInstanceOf(VersionMismatchError);
    expect(isV1Error(stale, "precondition_failed")).toBe(true);
    expect(isV1Error(old, "precondition_failed")).toBe(false);
    expect(isV1Error(old)).toBe(true);
    expect(isV1Error(new Error("x"))).toBe(false);
  });

  it("flags retryable errors and parses Retry-After seconds", async () => {
    const rl = await getWolf([429, env("rate_limited")], [429, env("rate_limited"), { "retry-after": "7" }]);
    expect(rl).toMatchObject({ retryable: true, retryAfterSeconds: undefined });
    const rl2 = await getWolf([429, env("rate_limited"), { "retry-after": "7" }]);
    expect(rl2).toMatchObject({ retryable: true, retryAfterSeconds: 7 });
    expect((await getWolf([503, env("machine_offline")])).retryable).toBe(true);
    expect((await getWolf([504, env("machine_timeout")])).retryable).toBe(true);
    expect((await getWolf([404, env("not_found")])).retryable).toBe(false);
    expect((await getWolf([412, env("precondition_failed")])).retryable).toBe(false);
    const f = ((_: unknown, init?: RequestInit) => new Promise((_r, rej) => init?.signal?.addEventListener("abort", () => rej(new Error("a"))))) as unknown as typeof fetch;
    const t = await fail(createV1Client({ baseUrl: "http://hub", fetch: f, requestTimeoutMs: 5 }).wolves.get({ path: { name: "hal" } }));
    expect(t).toMatchObject({ code: "timeout", retryable: true });
  });
});

describe("writes: Idempotency-Key and If-Match", () => {
  const ok = [200, { ok: true }] as Answer;
  it("a POST carries a generated Idempotency-Key, a GET carries none", async () => {
    const s = answers(ok);
    await mk(s).threads.abort({ path: { id: "t1" } });
    expect(s.sent[0]!.headers["Idempotency-Key"]).toMatch(/^[0-9a-f-]{20,}$/);
    const g = answers([200, {}]);
    await mk(g).wolves.get({ path: { name: "hal" } }).catch(() => undefined);
    expect(g.sent[0]!.headers["Idempotency-Key"]).toBeUndefined();
  });

  it("two logical calls get different keys; a caller-supplied key is sent as given", async () => {
    const s = answers(ok);
    const c = mk(s);
    await c.threads.abort({ path: { id: "t1" } });
    await c.threads.abort({ path: { id: "t1" } });
    await c.threads.abort({ path: { id: "t1" } }, { idempotencyKey: "mine-1" });
    expect(s.sent[0]!.headers["Idempotency-Key"]).not.toBe(s.sent[1]!.headers["Idempotency-Key"]);
    expect(s.sent[2]!.headers["Idempotency-Key"]).toBe("mine-1");
  });

  it("a failed write exposes its key; passing it back retries with the same key", async () => {
    const s = answers([503, env("machine_offline")], ok);
    const c = mk(s);
    const e = await fail(c.threads.abort({ path: { id: "t1" } }));
    expect(e.idempotencyKey).toBe(s.sent[0]!.headers["Idempotency-Key"]);
    await c.threads.abort({ path: { id: "t1" } }, { idempotencyKey: e.idempotencyKey! });
    expect(s.sent[1]!.headers["Idempotency-Key"]).toBe(e.idempotencyKey);
  });

  it("ifMatch is sent as If-Match on a write", async () => {
    const s = answers([200, {}]);
    await mk(s).work.update({ path: { id: "w1" }, body: { note: "x" } }, { ifMatch: "W/5" }).catch(() => undefined);
    expect(s.sent[0]).toMatchObject({ method: "PATCH" });
    expect(s.sent[0]!.headers["If-Match"]).toBe("W/5");
    const n = answers([200, {}]);
    await mk(n).work.update({ path: { id: "w1" }, body: { note: "x" } }).catch(() => undefined);
    expect(n.sent[0]!.headers["If-Match"]).toBeUndefined();
  });
});
