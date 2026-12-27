/** /v1/threads/:id/model: a thread stores a coding model {provider,id} (null = wolf default) that survives a restart; refused when the hub catalog says it cannot run. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScriptedEngine } from "../testing/scripted-engine.js";
import { WolfServer } from "../server.js";

const CATALOG = {
  source: "builtin",
  models: [
    { provider: "anthropic", id: "good", label: "Good", kind: "chat", codingChat: true, reachable: true },
    { provider: "anthropic", id: "nokey", label: "No key", kind: "chat", codingChat: true, reachable: false, reason: "no-key" },
    { provider: "openai", id: "chatty", label: "Chatty", kind: "chat", codingChat: false, reachable: true },
    { provider: "openai", id: "whisper", label: "Whisper", kind: "speech", reachable: true },
  ],
};

let hub: Server | undefined;
let den: string | undefined;
let server: WolfServer | undefined;
afterEach(async () => {
  await server?.close();
  await new Promise<void>((r) => (hub ? hub.close(() => r()) : r()));
  if (den) rmSync(den, { recursive: true, force: true });
  hub = den = server = home = undefined;
});

const engines = new Map<string, ScriptedEngine>();
let n = 0;
const conversations = {
  create: async () => {
    const e = new ScriptedEngine({ delayMs: 1, id: `${100 + ++n}` });
    engines.set(e.id, e);
    return e;
  },
  get: async (id: string) => engines.get(id),
  setTier: async (conv: ScriptedEngine, tier: string, stored?: { provider: string; id: string } | null) =>
    conv.configure({ model: { provider: "scripted", modelId: stored ? stored.id : tier } }),
};

let home: ScriptedEngine | undefined;
async function start(work?: { endpoint: string; token: string }): Promise<string> {
  server = new WolfServer({
    name: "w",
    den: den!,
    conversation: home ?? new ScriptedEngine({ delayMs: 1, id: "900" }),
    conversations,
    ...(home
      ? { tierModels: { main: "m-main", smart: "m-smart", fast: "m-fast" }, tierProviders: { main: "anthropic", smart: "anthropic", fast: "anthropic" } }
      : {}),
    ...(work ? { work } : {}),
  });
  await server.attach();
  return server.listen();
}
async function boot(): Promise<string> {
  hub = createServer((req, res) => {
    if (!(req.url ?? "").startsWith("/v1/models?wolf=w")) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(CATALOG));
  });
  await new Promise<void>((r) => hub!.listen(0, "127.0.0.1", r));
  den = mkdtempSync(join(tmpdir(), "wolfd-model-"));
  return start({ endpoint: `http://127.0.0.1:${(hub.address() as AddressInfo).port}`, token: "tok" });
}
const path = (id: string) => `/v1/threads/${encodeURIComponent(id)}/model`;
const put = (url: string, id: string, body: unknown) => fetch(url + path(id), { method: "PUT", body: JSON.stringify(body) });
const get2 = (url: string, id: string) => fetch(url + path(id));
const get = (url: string, id: string) => fetch(url + path(id)).then((r) => r.json());

describe("thread model", () => {
  it("stores a model per thread (home and feature), clears it with null, and keeps it across a restart", async () => {
    const url = await boot();
    const f = await fetch(`${url}/v1/threads?wolf=w`, { method: "POST", body: JSON.stringify({ kind: "feature", workItemId: "work-wolfpack-feat0001" }) }).then(
      (r) => r.json(),
    );
    expect(await get(url, "w/home")).toEqual({ model: null });
    const good = { provider: "anthropic", id: "good" };
    expect((await fetch(url + `/v1/threads/${encodeURIComponent(f.id)}`, { method: "PATCH", body: JSON.stringify({ tier: "smart" }) })).status).toBe(200);
    expect(await (await put(url, "w/home", { model: good })).json()).toEqual({ model: good });
    expect((await put(url, f.id, { model: good })).status).toBe(200);
    expect((await put(url, f.id, { model: null })).status).toBe(200);
    expect(await get(url, f.id)).toEqual({ model: null });
    expect((await put(url, f.id, { model: good })).status).toBe(200);
    await server!.close();
    const again = await start();
    expect(await get(again, "w/home")).toEqual({ model: good });
    expect(await get(again, f.id)).toEqual({ model: good });
    // the model write left the tier alone
    expect((await fetch(again + `/v1/threads/${encodeURIComponent(f.id)}/settings`).then((r) => r.json())).tier).toBe("smart");
  });

  it("refuses unknown, non-coding, speech and unreachable models, and stores nothing", async () => {
    const url = await boot();
    for (const model of [
      { provider: "x", id: "nope" },
      { provider: "openai", id: "chatty" },
      { provider: "openai", id: "whisper" },
      { provider: "anthropic", id: "nokey" },
    ]) {
      const r = await put(url, "w/home", { model });
      expect(r.status).toBe(400);
    }
    expect(await get(url, "w/home")).toEqual({ model: null });
  });

  it("answers 404 for an unknown thread and 400 for a bad body", async () => {
    const url = await boot();
    expect((await get2(url, "w/nope")).status).toBe(404);
    expect((await put(url, "w/nope", { model: null })).status).toBe(404);
    for (const body of [{}, { model: { provider: "anthropic" } }, { model: null, extra: 1 }]) expect((await put(url, "w/home", body)).status).toBe(400);
  });

  it("answers 502 engine_error when no hub is configured", async () => {
    den = mkdtempSync(join(tmpdir(), "wolfd-model-"));
    const url = await start();
    const r = await put(url, "w/home", { model: { provider: "anthropic", id: "good" } });
    expect(r.status).toBe(502);
    expect((await r.json()).error.code).toBe("engine_error");
  });

  it("refuses to set a model when the hub cannot be asked, but still clears one", async () => {
    den = mkdtempSync(join(tmpdir(), "wolfd-model-"));
    const url = await start({ endpoint: "http://127.0.0.1:1", token: "tok" });
    const r = await put(url, "w/home", { model: { provider: "anthropic", id: "good" } });
    expect(r.status).toBe(502);
    expect((await put(url, "w/home", { model: null })).status).toBe(200);
  });

  it("a model PUT configures an idle thread now, waits for the next turn while one runs, and null returns to the tier model", async () => {
    home = new ScriptedEngine({ delayMs: 80, id: "900" });
    const url = await boot();
    const good = { provider: "anthropic", id: "good" };
    expect(await (await put(url, "w/home", { model: good })).json()).toEqual({
      model: good,
      effective: { provider: "anthropic", id: "good" },
      fallback: false,
    });
    expect(home.configured).toEqual([{ model: { provider: "scripted", modelId: "good" } }]);
    expect(await get(url, "w/home")).toEqual({ model: good, effective: { provider: "anthropic", id: "good" }, fallback: false });
    await fetch(`${url}/v1/threads/w%2Fhome/submit`, { method: "POST", body: JSON.stringify({ input: "go", whenBusy: "reject" }) });
    expect((await put(url, "w/home", { model: null })).status).toBe(200);
    expect(home.configured).toHaveLength(1); // the running turn keeps its model
    await vi.waitFor(() => expect(home!.configured[1]).toEqual({ model: { provider: "scripted", modelId: "main" } }), { timeout: 5000 });
    expect(await get(url, "w/home")).toEqual({ model: null, effective: { provider: "anthropic", id: "m-main" }, fallback: false });
  });
});
