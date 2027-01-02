/** /v1/threads/:id/focus: a thread focuses a workspace or an item; it excludes nobody (two threads may focus one item) and writes no binding file. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readFocus } from "@wolfpack/memory";
import { parseWolfEvent } from "@wolfpack/protocol";
import { ScriptedEngine } from "../testing/scripted-engine.js";
import { ActivityTap } from "../activity/activity-tap.js";
import { FocusOps, type FocusOpsDeps } from "./focus-ops.js";
import { WolfServer } from "../server.js";

const ITEMS: Record<string, Record<string, unknown>> = {
  "work-wolfpack-feat0001": { id: "work-wolfpack-feat0001", kind: "feature", title: "Feat", stage: "in_build", domain: "wolfpack", dependsOn: [] },
  "work-wolfpack-task0001": {
    id: "work-wolfpack-task0001",
    kind: "task",
    title: "T1",
    stage: "plan",
    domain: "wolfpack",
    dependsOn: [],
    partOf: "work-wolfpack-feat0001",
  },
  "work-wolfpack-task0002": {
    id: "work-wolfpack-task0002",
    kind: "task",
    title: "T2",
    stage: "plan",
    domain: "wolfpack",
    dependsOn: [],
    partOf: "work-wolfpack-feat0001",
  },
  "work-wolfpack-stray001": {
    id: "work-wolfpack-stray001",
    kind: "task",
    title: "Stray",
    stage: "plan",
    domain: "wolfpack",
    dependsOn: [],
    partOf: "work-wolfpack-feat0009",
  },
  "work-wolfpack-feat0003": {
    id: "work-wolfpack-feat0003",
    kind: "feature",
    title: "Old",
    stage: "shipped",
    archived: true,
    domain: "wolfpack",
    dependsOn: [],
  },
  "work-wolfpack-task0003": {
    id: "work-wolfpack-task0003",
    kind: "task",
    title: "T3",
    stage: "plan",
    domain: "wolfpack",
    dependsOn: [],
    partOf: "work-wolfpack-feat0003",
  },
};

let workApi: Server | undefined;
let den: string | undefined;
let server: WolfServer | undefined;
afterEach(async () => {
  await server?.close();
  await new Promise<void>((r) => (workApi ? workApi.close(() => r()) : r()));
  if (den) rmSync(den, { recursive: true, force: true });
  workApi = den = server = undefined;
});

async function boot(): Promise<{ url: string; den: string }> {
  workApi = createServer((req, res) => {
    const item = ITEMS[decodeURIComponent((req.url ?? "").replace(/^\/v1\/work\//, ""))];
    if (!item)
      return void res
        .writeHead(404, { "content-type": "application/json" })
        .end(JSON.stringify({ error: { code: "not_found", message: "no", requestId: "r1" } }));
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ item, body: "" }));
  });
  await new Promise<void>((r) => workApi!.listen(0, "127.0.0.1", r));
  const endpoint = `http://127.0.0.1:${(workApi.address() as AddressInfo).port}`;
  den = mkdtempSync(join(tmpdir(), "wolfd-bind-"));
  let n = 0;
  const engines = new Map<string, ScriptedEngine>();
  const conversations = {
    create: async () => {
      const e = new ScriptedEngine({ delayMs: 1, id: `${100 + ++n}` });
      engines.set(e.id, e);
      return e;
    },
    get: async (id: string) => engines.get(id),
  };
  server = new WolfServer({ name: "w", den, conversation: new ScriptedEngine({ delayMs: 1, id: "900" }), conversations, work: { endpoint, token: "tok" } });
  await server.attach();
  return { url: await server.listen(), den };
}
const feature = (url: string, workItemId: string) =>
  fetch(`${url}/v1/threads?wolf=w`, { method: "POST", body: JSON.stringify({ kind: "feature", workItemId }) }).then((r) => r.json());
const bind = (url: string, threadId: string, itemId: string) =>
  fetch(`${url}/v1/threads/${encodeURIComponent(threadId)}/focus`, { method: "PUT", body: JSON.stringify({ itemId }) });

const focusOf = (url: string, threadId: string) => fetch(`${url}/v1/threads/${encodeURIComponent(threadId)}/focus`).then((r) => r.json());

describe("thread focus", () => {
  it("focuses a task of the feature (feature id kept) and back to the feature, and writes no binding file", async () => {
    const { url, den } = await boot();
    const t = await feature(url, "work-wolfpack-feat0001");
    const r = await bind(url, t.id, "work-wolfpack-task0001");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ workspace: "wolfpack", itemId: "work-wolfpack-task0001" });
    expect(readFocus(den, t.id)).toMatchObject({ itemId: "work-wolfpack-task0001", workspace: "wolfpack", featureId: "work-wolfpack-feat0001" });
    expect(existsSync(join(den, "factory", "conversations", "101", "active-task.json"))).toBe(false);
    expect((await bind(url, t.id, "work-wolfpack-feat0001")).status).toBe(200);
    expect((await focusOf(url, t.id)).itemId).toBe("work-wolfpack-feat0001");
  });

  it("lets two threads focus one item; delete clears only its own", async () => {
    const { url } = await boot();
    const a = await feature(url, "work-wolfpack-feat0001");
    expect((await bind(url, a.id, "work-wolfpack-task0001")).status).toBe(200);
    expect((await bind(url, "w/home", "work-wolfpack-task0001")).status).toBe(200);
    expect((await focusOf(url, "w/home")).itemId).toBe("work-wolfpack-task0001");
    await fetch(`${url}/v1/threads/${encodeURIComponent("w/home")}/focus`, { method: "DELETE" });
    expect(await focusOf(url, "w/home")).toEqual({ workspace: null, itemId: null });
    expect((await focusOf(url, a.id)).itemId).toBe("work-wolfpack-task0001");
  });

  it("survives a wolfd restart", async () => {
    const { url, den } = await boot();
    expect((await bind(url, "w/home", "work-wolfpack-task0002")).status).toBe(200);
    await server!.close();
    server = new WolfServer({ name: "w", den, conversation: new ScriptedEngine({ delayMs: 1, id: "900" }) });
    await server.attach();
    const again = await server.listen();
    expect((await focusOf(again, "w/home")).itemId).toBe("work-wolfpack-task0002");
  });

  it("refuses another feature's task, a workspace item, an unknown item and a malformed id", async () => {
    const { url } = await boot();
    const t = await feature(url, "work-wolfpack-feat0001");
    expect((await (await bind(url, t.id, "work-wolfpack-stray001")).json()).error.message).toMatch(/not a task of this thread's feature/);
    expect((await bind(url, "w/home", "work-wolfpack-feat0001")).status).toBe(400);
    expect((await bind(url, t.id, "work-wolfpack-nope0001")).status).toBe(404);
    expect((await bind(url, t.id, "../x")).status).toBe(400);
  });

  it("refuses on a closed (graduated) thread", async () => {
    const { url, den } = await boot();
    const t = await feature(url, "work-wolfpack-feat0003");
    const r = await bind(url, t.id, "work-wolfpack-task0003");
    expect(r.status).toBe(409);
    expect((await r.json()).error.code).toBe("thread_closed");
    expect(readFocus(den, t.id)?.itemId).not.toBe("work-wolfpack-task0003");
  });

  it("emits thread.focus-changed on focus and clear, and thread.closed once when the thread closes", async () => {
    const { url } = await boot();
    const t = await feature(url, "work-wolfpack-feat0001");
    const ac = new AbortController();
    const stream = await fetch(`${url}/v1/wolves/w/activity`, { signal: ac.signal });
    const reader = stream.body!.getReader();
    const dec = new TextDecoder();
    let text = "";
    const until = async (needle: string) => {
      while (!text.includes(needle)) {
        const r = await reader.read();
        if (r.done) throw new Error("stream ended: " + text);
        text += dec.decode(r.value);
      }
    };
    await until("connected");
    await bind(url, t.id, "work-wolfpack-task0001");
    await fetch(`${url}/v1/threads/${encodeURIComponent(t.id)}/focus`, { method: "DELETE" });
    await fetch(`${url}/v1/threads/${encodeURIComponent(t.id)}`, { method: "PATCH", body: JSON.stringify({ closed: true }) });
    await until("thread.closed");
    ac.abort();
    const events = text
      .split("\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => JSON.parse(l.slice(6)) as { type: string; data?: Record<string, unknown> });
    // Every wolf event this wolfd emitted here (status, updated, focus-changed, closed, ...) validates against its protocol schema.
    for (const e of events) expect(parseWolfEvent(e).kind, JSON.stringify(e)).toBe("event");
    const mine = events.filter((e) => e.type.startsWith("thread."));
    expect(mine.map((e) => e.type)).toEqual(["thread.focus-changed", "thread.focus-changed", "thread.closed"]);
    expect(mine[0]!.data).toMatchObject({ threadId: t.id, focus: { workspace: "wolfpack", itemId: "work-wolfpack-task0001" } });
    expect(mine[1]!.data).toMatchObject({ threadId: t.id, focus: null, previousItemId: "work-wolfpack-task0001" });
    expect(mine[2]!.data).toMatchObject({ threadId: t.id, reason: expect.any(String) });
  });

  it("answers PUT and DELETE with the focus view, and DELETE on an unfocused thread changes and announces nothing", async () => {
    const { url } = await boot();
    const t = await feature(url, "work-wolfpack-feat0001");
    const ac = new AbortController();
    const stream = await fetch(`${url}/v1/wolves/w/activity`, { signal: ac.signal });
    const reader = stream.body!.getReader();
    const dec = new TextDecoder();
    let text = "";
    const until = async (needle: string) => {
      while (!text.includes(needle)) {
        const r = await reader.read();
        if (r.done) throw new Error("stream ended: " + text);
        text += dec.decode(r.value);
      }
    };
    await until("connected");
    const del = () => fetch(`${url}/v1/threads/${encodeURIComponent(t.id)}/focus`, { method: "DELETE" });
    const put = await bind(url, t.id, "work-wolfpack-task0001");
    expect([put.status, await put.json()]).toEqual([200, { workspace: "wolfpack", itemId: "work-wolfpack-task0001" }]);
    const first = await del();
    expect([first.status, await first.json()]).toEqual([200, { workspace: null, itemId: null }]);
    const second = await del();
    expect([second.status, await second.json()]).toEqual([200, { workspace: null, itemId: null }]);
    await fetch(`${url}/v1/threads/${encodeURIComponent(t.id)}`, { method: "PATCH", body: JSON.stringify({ closed: true }) });
    await until("thread.closed");
    ac.abort();
    const events = text
      .split("\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => JSON.parse(l.slice(6)) as { type: string });
    // PUT and the first DELETE each announce once; the second DELETE announces nothing.
    expect(events.filter((e) => e.type === "thread.focus-changed")).toHaveLength(2);
  });
});

describe("presence rows", () => {
  it("list every idle thread that has a focus, dormant ones after the live ones", () => {
    const at = { workspace: "demo", since: "2026-12-10T12:00:00.000Z" };
    const ops = new FocusOps({
      threads: new Map([
        ["w/home", {}],
        ["w/quiet", {}],
      ]),
      dormant: () => new Map([["w/sub-1", { closed: false }]]),
      focusStore: { list: () => new Map([["w/sub-1", at], ["w/home", at], ["w/gone", at]]) },
    } as unknown as FocusOpsDeps);
    const rows = ops.presenceThreads({ presenceThreads: () => [] } as unknown as ActivityTap);
    expect(rows.map((r) => r.id)).toEqual(["w/home", "w/sub-1"]);
  });
});
