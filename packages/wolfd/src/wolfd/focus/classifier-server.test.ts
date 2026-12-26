/**
 * The classifier wired through wolfd (F13 task 6): an owner message ends a turn, the fast model (a stand-in) says what it
 * is, a card is raised on the thread, and the owner's answer does what it says against a stubbed hub: the scope card's
 * Add creates a task under the feature, the switch card's Yes moves focus (`thread.focus-changed`) and files the notes
 * held meanwhile on the new focus.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFocus } from "@wolfpack/memory";
import type { ToolContext } from "@wolfpack/engine/extension";
import { ScriptedEngine } from "../testing/scripted-engine.js";
import { WolfServer } from "../server.js";
import { ThreadRuntime } from "../threads/thread.js";
import { ThreadBridge, createThreadTools } from "../threads/thread-tools.js";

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
};
const HOME = "w/home";

let hub: Server | undefined;
let den: string | undefined;
let server: WolfServer | undefined;
const created: Array<Record<string, unknown>> = [];
const patched: Array<{ id: string; body: Record<string, unknown> }> = [];
afterEach(async () => {
  await server?.close();
  await new Promise<void>((r) => (hub ? hub.close(() => r()) : r()));
  if (den) rmSync(den, { recursive: true, force: true });
  hub = den = server = undefined;
  created.length = patched.length = 0;
  workDelayMs = 0;
  failCreate = false;
});

/** A ScriptedEngine that records the text of every submit, so a test reads what the agent received. */
class RecordingEngine extends ScriptedEngine {
  readonly received: Array<{ text: string; whenBusy: string }> = [];
  override async submit(opts: Parameters<ScriptedEngine["submit"]>[0]) {
    this.received.push({ text: typeof opts.input === "string" ? opts.input : JSON.stringify(opts.input), whenBusy: opts.whenBusy });
    return super.submit(opts);
  }
}
let engine: RecordingEngine | undefined;
let workDelayMs = 0;
/** The hub refuses to create a work item (the scope card's apply step fails). */
let failCreate = false;
let bridge: ThreadBridge | undefined;
/** Feature-thread conversations by id (the home thread is `engine`). */
const engines = new Map<string, ScriptedEngine>();

async function boot(verdicts: string[], delayMs = 1): Promise<string> {
  hub = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>) : {};
      const send = (code: number, json: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(json));
      if (req.method === "POST" && req.url === "/v1/work") {
        if (failCreate) return void send(500, { error: { code: "engine_error", message: "hub down" } });
        created.push(body);
        const item = { id: "work-wolfpack-new00001", kind: "task", title: body.title, stage: "plan", domain: "wolfpack", dependsOn: [], partOf: body.partOf };
        return void setTimeout(() => send(200, { id: item.id, item, body: "" }), workDelayMs);
      }
      const id = decodeURIComponent((req.url ?? "").replace(/^\/v1\/work\//, ""));
      const rec = /^(.+)\/record$/.exec(id);
      if (req.method === "POST" && rec) return (patched.push({ id: rec[1]!, body }), send(200, { ok: true, etag: "1.1", added: 1 }));
      const item = ITEMS[id];
      return item ? send(200, { item, body: "" }) : send(404, {});
    });
  });
  await new Promise<void>((r) => hub!.listen(0, "127.0.0.1", r));
  const endpoint = `http://127.0.0.1:${(hub.address() as AddressInfo).port}`;
  den = mkdtempSync(join(tmpdir(), "wolfd-classifier-"));
  const queue = [...verdicts];
  let n = 0;
  engines.clear();
  const conversations = {
    create: async () => {
      const e = new ScriptedEngine({ delayMs: 20, id: `${100 + ++n}` });
      engines.set(e.id, e);
      return e;
    },
    get: async (id: string) => engines.get(id),
  };
  server = new WolfServer({
    name: "w",
    den,
    conversation: (engine = new RecordingEngine({ delayMs, id: "900" })),
    conversations,
    threadBridge: (bridge = new ThreadBridge()),
    work: { endpoint, token: "tok" },
    classifierModel: async () => queue.shift() ?? '{"verdict":"stay"}',
  });
  await server.attach();
  return server.listen();
}

const api = (url: string, path: string, method: string, body?: unknown) =>
  fetch(`${url}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).then((r) => r.json() as Promise<any>);
const say = (url: string, input: string) => api(url, `/v1/threads/${encodeURIComponent(HOME)}/submit`, "POST", { input, whenBusy: "followUp" });
const cards = async (url: string) => (await api(url, "/v1/wolves/w/cards", "GET")).cards as Array<{ callId: string; card: { tool: string; title?: string } }>;
async function until<T>(fn: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const v = await fn();
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out");
}
const answer = (url: string, callId: string, tool: string, value: string) =>
  api(url, `/v1/threads/${encodeURIComponent(HOME)}/cards/${callId}/answer`, "POST", { tool, answers: { choice: { value } } });

describe("the classifier through wolfd", () => {
  it("a scope-type owner message in a feature thread raises no card and reaches the agent", async () => {
    const url = await boot([JSON.stringify({ verdict: "scope", title: "Fix the ranger cache" })]);
    await api(url, `/v1/threads/${encodeURIComponent(HOME)}/focus`, "PUT", { itemId: "work-wolfpack-task0001" });
    await say(url, "also fix the ranger cache");
    await new Promise((r) => setTimeout(r, 150)); // the turn ended and the classifier ran
    expect(await cards(url)).toEqual([]);
    expect(created).toEqual([]);
    expect(engine!.received.map((r) => r.text)).toContain("also fix the ranger cache");
  });

  it("switch card: a note typed while it is pending is filed to the new focus on Yes, and focus moves", async () => {
    const sw = JSON.stringify({ verdict: "switch", item: "work-wolfpack-task0002", title: "T2" });
    const url = await boot([sw, sw]);
    await api(url, `/v1/threads/${encodeURIComponent(HOME)}/focus`, "PUT", { itemId: "work-wolfpack-task0001" });
    await say(url, "let us do t2");
    await new Promise((r) => setTimeout(r, 100));
    await say(url, "t2 now");
    const raised = await until(async () => (await cards(url)).find((c) => c.card.tool === "switch_focus"));
    await say(url, "remember the demo flag"); // held: the card is pending
    await answer(url, raised.callId, "switch_focus", "yes");
    expect(readFocus(den!, HOME)?.itemId).toBe("work-wolfpack-task0002");
    expect(patched.map((p) => ({ id: p.id, text: (p.body.lines as Array<{ text: string }>)[0]?.text }))).toEqual([
      { id: "work-wolfpack-task0002", text: "remember the demo flag" },
    ]);
  });
});
