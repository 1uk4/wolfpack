import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { V1ClientError } from "./index.js";
import { createMachineOps, pickTransport } from "./machine-ops.js";

// Plain stand-ins for Response (browser-safety runs without Node globals).
interface Sent { url: string; method: string; headers: Record<string, string>; body?: unknown }
type Answer = [status: number, body: unknown];
/** Routes by URL prefix; an answer that is a function is called per request (successive polls). */
function routes(table: Record<string, Answer | (() => Answer)>): { fetch: typeof fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const f = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    sent.push({ url, method: init?.method ?? "GET", headers: init?.headers as Record<string, string>, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const key = Object.keys(table).find((k) => url.startsWith(k));
    if (!key) throw new Error(`unexpected request ${url}`);
    const a = table[key]!;
    const [status, body] = typeof a === "function" ? a() : a;
    return { ok: status < 300, status, headers: { get: () => null }, json: async () => body } as unknown as Response;
  }) as unknown as typeof fetch;
  return { fetch: f, sent };
}
const cmd = (lines: string[]): Answer => [200, { id: "c-1", ok: true, data: { lines, truncated: false } }];
const make = (fetch: typeof globalThis.fetch) =>
  createMachineOps({ hub: { baseUrl: "http://hub.test", token: "tok" }, agents: { direct: { baseUrl: "http://agent.test:4200", apiKey: "k" } }, fetch, pollMs: 1 });
const collect = async <T>(it: AsyncIterable<T>): Promise<T[]> => { const out: T[] = []; for await (const x of it) out.push(x); return out; };

describe("pickTransport", () => {
  it("uses the agent only for a machine the client was given a direct agent for", () => {
    const agents = { direct: { baseUrl: "http://a", apiKey: "k" } };
    expect(pickTransport("direct", agents)).toBe("agent");
    expect(pickTransport("other", agents)).toBe("hub");
    expect(pickTransport(undefined, agents)).toBe("hub");
    expect(pickTransport("direct", undefined)).toBe("hub");
  });
});

describe("logs (work-wolfpack-dTOU1ga)", () => {
  it("yields the same lines over the agent and over the hub's logs.fetch command, and each goes where its machine says", async () => {
    const s = routes({
      "http://agent.test:4200/logs/ranger": [200, { lines: ["a", "b", "c"] }],
      "http://hub.test/v1/machines/far/commands": cmd(["a", "b", "c"]),
    });
    const ops = make(s.fetch);
    const viaAgent = await collect(ops.logs({ machine: "direct", service: "ranger", lines: 3 }));
    const viaHub = await collect(ops.logs({ machine: "far", service: "ranger", lines: 3 }));
    expect(viaAgent).toEqual(["a", "b", "c"]);
    expect(viaHub).toEqual(viaAgent);
    expect(s.sent[0]).toMatchObject({ url: "http://agent.test:4200/logs/ranger?lines=3", headers: { "X-API-Key": "k" } });
    expect(s.sent[1]).toMatchObject({ url: "http://hub.test/v1/machines/far/commands", method: "POST", body: { kind: "logs.fetch", args: { service: "ranger", lines: 3 } }, headers: { Authorization: "Bearer tok" } });
  });

  it("throws the same typed not_found whether the agent or the hub says the log is unknown", async () => {
    const s = routes({
      "http://agent.test:4200/logs/x": [404, { error: "no such wolf" }],
      "http://hub.test/v1/machines/far/commands": [200, { id: "c-2", ok: false, code: "unknown_service", message: "no log for x" }],
    });
    const ops = make(s.fetch);
    for (const machine of ["direct", "far"]) {
      const e = await collect(ops.logs({ machine, service: "x" })).catch((err: unknown) => err);
      expect(e).toBeInstanceOf(V1ClientError);
      expect(e).toMatchObject({ code: "not_found" });
    }
  });

  it("maps a machine that is offline to the retryable machine_offline error (hub 409 body is a result, not a transport failure)", async () => {
    const s = routes({ "http://hub.test/v1/machines/far/commands": [409, { id: "c-3", ok: false, code: "not_sent_offline" }] });
    const e = await collect(make(s.fetch).logs({ machine: "far", service: "ranger" })).catch((err: unknown) => err);
    expect(e).toMatchObject({ code: "machine_offline", retryable: true });
  });

  it("a 401 is `unauthenticated` on both transports, and a legacy `unauthorized` body is renamed like everywhere else in the SDK", async () => {
    const s = routes({
      "http://agent.test:4200/logs/x": [401, { error: "bad key" }],
      "http://hub.test/v1/machines/far/commands": [401, { code: "unauthorized", message: "no" }],
    });
    const ops = make(s.fetch);
    for (const machine of ["direct", "far"]) {
      const e = await collect(ops.logs({ machine, service: "x" })).catch((err: unknown) => err);
      expect(e).toMatchObject({ code: "unauthenticated" });
    }
  });

  it("follow leaves no abort listeners behind and a pre-aborted signal returns without polling", async () => {
    let added = 0;
    let removed = 0;
    const ctl = new AbortController();
    const sig = ctl.signal;
    const add = sig.addEventListener.bind(sig);
    const rem = sig.removeEventListener.bind(sig);
    sig.addEventListener = ((t: string, l: EventListenerOrEventListenerObject, o?: unknown) => { if (t === "abort") added++; add(t, l, o as AddEventListenerOptions); }) as typeof sig.addEventListener;
    sig.removeEventListener = ((t: string, l: EventListenerOrEventListenerObject, o?: unknown) => { if (t === "abort") removed++; rem(t, l, o as EventListenerOptions); }) as typeof sig.removeEventListener;
    let polls = 0;
    const s = routes({ "http://agent.test:4200/logs/ranger": () => { polls++; return [200, { lines: [`l${polls}`] }]; } });
    for await (const _ of make(s.fetch).logs({ machine: "direct", service: "ranger", follow: true }, { signal: sig })) if (polls >= 6) ctl.abort();
    expect(added - removed).toBeLessThanOrEqual(1);
    const done = new AbortController();
    done.abort();
    const before = Date.now();
    await collect(make(s.fetch).logs({ machine: "direct", service: "ranger", follow: true }, { signal: done.signal })).catch(() => {});
    expect(Date.now() - before).toBeLessThan(500);
  });

  it("follow yields the tail, then only lines that are new at each poll, until aborted", async () => {
    const polls = [["a", "b"], ["a", "b"], ["b", "c", "d"], ["e"]];
    let n = 0;
    const s = routes({ "http://agent.test:4200/logs/ranger": () => [200, { lines: polls[Math.min(n++, polls.length - 1)] }] });
    const ctl = new AbortController();
    const got: string[] = [];
    for await (const line of make(s.fetch).logs({ machine: "direct", service: "ranger", follow: true }, { signal: ctl.signal })) {
      got.push(line);
      if (line === "e") ctl.abort();
    }
    expect(got).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("follow works the same over the hub command", async () => {
    const polls = [["a"], ["a", "b"]];
    let n = 0;
    const s = routes({ "http://hub.test/v1/machines/far/commands": () => cmd(polls[Math.min(n++, polls.length - 1)]!) });
    const ctl = new AbortController();
    const got: string[] = [];
    for await (const line of make(s.fetch).logs({ machine: "far", service: "ranger", follow: true }, { signal: ctl.signal })) {
      got.push(line);
      if (line === "b") ctl.abort();
    }
    expect(got).toEqual(["a", "b"]);
  });
});

describe("status (work-wolfpack-dTOU1ga)", () => {
  it("answers the same wolf states from the agent and from the hub's wolf list", async () => {
    const s = routes({
      "http://agent.test:4200/wolves": [200, { wolves: [{ id: "w1", name: "ranger", runtime: "pi", active: true, serviceState: "active" }, { id: "w2", name: "howler", runtime: "pi", active: false, serviceState: "inactive" }] }],
      "http://hub.test/v1/wolves": [200, { wolves: [{ id: "w1", name: "ranger", host: "far", status: "online" }, { id: "w2", name: "howler", host: "far", status: "offline" }, { id: "w3", name: "elsewhere", host: "other", status: "online" }] }],
    });
    const ops = make(s.fetch);
    const expected = { wolves: [{ name: "ranger", state: "online" }, { name: "howler", state: "offline" }] };
    expect(await ops.status({ machine: "direct" })).toEqual(expected);
    expect(await ops.status({ machine: "far" })).toEqual(expected);
    expect(await ops.status({ machine: "far", wolf: "howler" })).toEqual({ wolves: [{ name: "howler", state: "offline" }] });
    const e = await ops.status({ machine: "far", wolf: "nope" }).catch((err: unknown) => err);
    expect(e).toMatchObject({ code: "not_found" });
  });
});

describe("the legacy agent key header", () => {
  it("is built in v1/transition.ts only: no other SDK source (outside comments and tests) names X-API-Key", () => {
    const root = dirname(fileURLToPath(import.meta.url));
    const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : [join(d, e.name)]));
    const code = (f: string) => readFileSync(f, "utf8").split("\n").filter((l) => !/^\s*(\*|\/\*|\/\/)/.test(l)).join("\n");
    const hits = files(root).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && /x-api-key/i.test(code(f))).map((f) => f.slice(root.length + 1));
    expect(hits).toEqual(["v1/transition.ts"]);
  });
});
