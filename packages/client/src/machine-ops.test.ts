import { describe, expect, it } from "vitest";
import { V1ClientError } from "./index.js";
import { createMachineOps } from "./machine-ops.js";

// Plain stand-ins for Response (browser-safety runs without Node globals).
interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
}
type Answer = [status: number, body: unknown];
/** Routes by URL prefix; an answer that is a function is called per request (successive polls). */
function routes(table: Record<string, Answer | (() => Answer)>): { fetch: typeof fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const f = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    sent.push({
      url,
      method: init?.method ?? "GET",
      headers: init?.headers as Record<string, string>,
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
    });
    const key = Object.keys(table).find((k) => url.startsWith(k));
    if (!key) throw new Error(`unexpected request ${url}`);
    const a = table[key]!;
    const [status, body] = typeof a === "function" ? a() : a;
    return { ok: status < 300, status, headers: { get: () => null }, json: async () => body } as unknown as Response;
  }) as unknown as typeof fetch;
  return { fetch: f, sent };
}
const cmd = (lines: string[]): Answer => [200, { id: "c-1", ok: true, data: { lines, truncated: false } }];
const make = (fetch: typeof globalThis.fetch) => createMachineOps({ hub: { baseUrl: "http://hub.test", token: "tok" }, fetch, pollMs: 1 });
const collect = async <T>(it: AsyncIterable<T>): Promise<T[]> => {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
};

describe("logs over the machine channel (work-wolfpack-hsWKiSN)", () => {
  it("returns the machine's lines from the hub's logs.fetch command, and makes no request to any other host", async () => {
    const s = routes({ "http://hub.test/v1/machines/far/commands": cmd(["a", "b", "c"]) });
    const got = await collect(make(s.fetch).logs({ machine: "far", service: "ranger", lines: 3 }));
    expect(got).toEqual(["a", "b", "c"]);
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({
      url: "http://hub.test/v1/machines/far/commands",
      method: "POST",
      body: { kind: "logs.fetch", args: { service: "ranger", lines: 3 } },
      headers: { Authorization: "Bearer tok" },
    });
  });

  it("throws a typed not_found when the machine says the log is unknown", async () => {
    const s = routes({ "http://hub.test/v1/machines/far/commands": [200, { id: "c-2", ok: false, code: "unknown_service", message: "no log for x" }] });
    const e = await collect(make(s.fetch).logs({ machine: "far", service: "x" })).catch((err: unknown) => err);
    expect(e).toBeInstanceOf(V1ClientError);
    expect(e).toMatchObject({ code: "not_found" });
  });

  it("fails at once with the retryable machine_offline when the machine is offline (one request, no wait; hub 409 body is a result, not a transport failure)", async () => {
    const s = routes({ "http://hub.test/v1/machines/far/commands": [409, { id: "c-3", ok: false, code: "not_sent_offline" }] });
    const started = Date.now();
    const e = await collect(make(s.fetch).logs({ machine: "far", service: "ranger" })).catch((err: unknown) => err);
    expect(e).toMatchObject({ code: "machine_offline", retryable: true });
    expect(s.sent).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("a 401 is `unauthenticated`, and the v1 envelope is read", async () => {
    const s = routes({ "http://hub.test/v1/machines/far/commands": [401, { error: { code: "unauthenticated", message: "no", requestId: "r" } }] });
    const e = await collect(make(s.fetch).logs({ machine: "far", service: "x" })).catch((err: unknown) => err);
    expect(e).toMatchObject({ code: "unauthenticated" });
  });

  it("follow leaves no abort listeners behind and a pre-aborted signal returns without polling", async () => {
    let added = 0;
    let removed = 0;
    const ctl = new AbortController();
    const sig = ctl.signal;
    const add = sig.addEventListener.bind(sig);
    const rem = sig.removeEventListener.bind(sig);
    sig.addEventListener = ((t: string, l: EventListenerOrEventListenerObject, o?: unknown) => {
      if (t === "abort") added++;
      add(t, l, o as AddEventListenerOptions);
    }) as typeof sig.addEventListener;
    sig.removeEventListener = ((t: string, l: EventListenerOrEventListenerObject, o?: unknown) => {
      if (t === "abort") removed++;
      rem(t, l, o as EventListenerOptions);
    }) as typeof sig.removeEventListener;
    let polls = 0;
    const s = routes({
      "http://hub.test/v1/machines/far/commands": () => {
        polls++;
        return cmd([`l${polls}`]);
      },
    });
    for await (const _ of make(s.fetch).logs({ machine: "far", service: "ranger", follow: true }, { signal: sig })) if (polls >= 6) ctl.abort();
    expect(added - removed).toBeLessThanOrEqual(1);
    const done = new AbortController();
    done.abort();
    const before = Date.now();
    await collect(make(s.fetch).logs({ machine: "far", service: "ranger", follow: true }, { signal: done.signal })).catch(() => {});
    expect(Date.now() - before).toBeLessThan(500);
  });

  it("follow yields the tail, then only lines that are new at each poll, until aborted", async () => {
    const polls = [["a", "b"], ["a", "b"], ["b", "c", "d"], ["e"]];
    let n = 0;
    const s = routes({ "http://hub.test/v1/machines/far/commands": () => cmd(polls[Math.min(n++, polls.length - 1)]!) });
    const ctl = new AbortController();
    const got: string[] = [];
    for await (const line of make(s.fetch).logs({ machine: "far", service: "ranger", follow: true }, { signal: ctl.signal })) {
      got.push(line);
      if (line === "e") ctl.abort();
    }
    expect(got).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe("status", () => {
  it("answers one machine's wolf states from the hub's wolf list; an unknown wolf is not_found", async () => {
    const s = routes({
      "http://hub.test/v1/wolves": [
        200,
        {
          wolves: [
            { id: "w1", name: "ranger", host: "far", status: "online" },
            { id: "w2", name: "howler", host: "far", status: "offline" },
            { id: "w3", name: "elsewhere", host: "other", status: "online" },
          ],
        },
      ],
    });
    const ops = make(s.fetch);
    expect(await ops.status({ machine: "far" })).toEqual({
      wolves: [
        { name: "ranger", state: "online" },
        { name: "howler", state: "offline" },
      ],
    });
    expect(await ops.status({ machine: "far", wolf: "howler" })).toEqual({ wolves: [{ name: "howler", state: "offline" }] });
    const e = await ops.status({ machine: "far", wolf: "nope" }).catch((err: unknown) => err);
    expect(e).toMatchObject({ code: "not_found" });
  });

  it("reads the v1 wolf page (machine, state) and ignores the legacy roster when both are present", async () => {
    const s = routes({
      "http://hub.test/v1/wolves": [
        200,
        {
          items: [
            { id: "ranger", name: "ranger", machine: "far", state: "busy", status: "busy" },
            { id: "alpha", name: "alpha", machine: "other", state: "online", status: "online" },
          ],
          next: null,
          wolves: [{ id: "stale", name: "stale", host: "far", status: "offline" }],
        },
      ],
    });
    expect(await make(s.fetch).status({ machine: "far" })).toEqual({ wolves: [{ name: "ranger", state: "busy" }] });
  });
});
