/** A loop's picked model (work-wolfpack-ik0WhkH): the run thread runs on it, or once on the wolf's default, and the hub is told which. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ScriptStep } from "@wolfpack/protocol/testing";
import { ScriptedEngine, type ScriptedEngineOptions } from "../testing/scripted-engine.js";
import { WolfServer } from "../server.js";

const ID = "work-wolfpack-loop0001";
const PICK = { provider: "anthropic", id: "m-pick" };
const DEFAULT = { provider: "anthropic", id: "m-main" };
const ANSWER: ScriptStep[] = [{ kind: "text", text: "All done.\nSUMMARY: fine" }];
const TOOL: ScriptStep[] = [{ kind: "tool", name: "bash", args: {}, updates: [], result: "ok" }];
const failOnPick =
  (script: ScriptStep[] = []): ScriptedEngineOptions["turn"] =>
  (model) =>
    model === "m-pick" ? { script, fail: "model not found" } : undefined;

let workApi: Server | undefined;
let den: string | undefined;
let server: WolfServer | undefined;
let results: Array<Record<string, unknown>> = [];
let engine: ScriptedEngine | undefined;
afterEach(async () => {
  await server?.close();
  await new Promise<void>((r) => (workApi ? workApi.close(() => r()) : r()));
  if (den) rmSync(den, { recursive: true, force: true });
  workApi = den = server = engine = undefined;
  results = [];
});

async function boot(o: { pick?: { provider: string; id: string }; turn?: ScriptedEngineOptions["turn"]; delayMs?: number; oldHub?: boolean } = {}) {
  workApi = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.method === "POST") {
        const body = JSON.parse(raw);
        results.push(body);
        if (o.oldHub && ("model" in body || "fallbackFrom" in body))
          return void res.writeHead(400).end(JSON.stringify({ error: { code: "invalid_request", message: "unrecognized keys", requestId: "r" } }));
        return void res.writeHead(200).end(JSON.stringify({ ok: true }));
      }
      const loop = { repeat: "0 2 * * *", whenBusy: "parallel", ifOffline: "skip", enabled: true, lastRun: null, ...(o.pick ? { model: o.pick } : {}) };
      const item = { id: ID, kind: "task", title: "Nightly", stage: "in_build", domain: "wolfpack", dependsOn: [], loop };
      res.end(JSON.stringify({ item, body: "## Prompt\n\nCheck the build.\n" }));
    });
  });
  await new Promise<void>((r) => workApi!.listen(0, "127.0.0.1", r));
  den = mkdtempSync(join(tmpdir(), "wolfd-loop-model-"));
  server = new WolfServer({
    name: "w",
    den,
    conversation: new ScriptedEngine({ delayMs: 1, id: "900" }),
    conversations: {
      create: async () => (engine = new ScriptedEngine({ delayMs: o.delayMs ?? 1, id: "101", script: ANSWER, ...(o.turn ? { turn: o.turn } : {}) })),
      get: async () => engine,
      setTier: async (conv: ScriptedEngine, _tier: string, stored?: { provider: string; id: string } | null) =>
        conv.configure({ model: { provider: "scripted", modelId: stored?.provider === "anthropic" ? stored.id : "m-main" } }),
    },
    tierModels: { main: "m-main", smart: "m-smart", fast: "m-fast" },
    tierProviders: { main: "anthropic", smart: "anthropic", fast: "anthropic" },
    work: { endpoint: `http://127.0.0.1:${(workApi.address() as AddressInfo).port}`, token: "tok" },
  });
  await server.attach();
  return server.listen();
}
const run = (url: string) =>
  fetch(`${url}/v1/wolves/w/loops/run`, { method: "POST", body: JSON.stringify({ workId: ID, runId: "r1", whenBusy: "parallel" }) }).then((r) => r.json());
const reported = async (n = 1) => {
  for (let i = 0; i < 400 && results.length < n; i++) await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 50));
  return results;
};

describe("a loop run's model", () => {
  it("applies the pick before the first prompt and reports it", async () => {
    const url = await boot({ pick: PICK });
    expect(await run(url)).toMatchObject({ status: "started", model: PICK });
    expect(await reported()).toEqual([{ status: "ok", summary: "fine", model: PICK }]);
    expect(engine!.ranOn).toEqual(["m-pick"]);
  });

  it("reports the wolf's default model for a loop without a pick", async () => {
    const url = await boot();
    const started = await run(url);
    expect(started).toEqual({ status: "started", threadId: `w/loop-${ID}-r1`, model: DEFAULT });
    expect(await reported()).toEqual([{ status: "ok", summary: "fine", model: DEFAULT }]);
    expect(engine!.configured).toEqual([]);
  });

  it("runs the default and names the pick when its provider is not registered", async () => {
    const pick = { provider: "openai", id: "gpt" };
    const url = await boot({ pick });
    expect(await run(url)).toMatchObject({ model: DEFAULT, fallbackFrom: pick });
    expect(await reported()).toEqual([{ status: "ok", summary: "fine", model: DEFAULT, fallbackFrom: pick }]);
  });

  it("sends the prompt once more on the default when the pick's turn errors with nothing done", async () => {
    const url = await boot({ pick: PICK, turn: failOnPick() });
    expect(await run(url)).toMatchObject({ model: PICK });
    expect(await reported()).toEqual([{ status: "ok", summary: "fine", model: DEFAULT, fallbackFrom: PICK }]);
    expect(engine!.ranOn).toEqual(["m-pick", "m-main"]);
  });

  it("does not send a third time when the default fails too", async () => {
    const url = await boot({ pick: PICK, turn: () => ({ script: [], fail: "down" }) });
    await run(url);
    expect(await reported()).toEqual([{ status: "failed", summary: "the turn ended in an error", model: DEFAULT, fallbackFrom: PICK }]);
    expect(engine!.ranOn).toEqual(["m-pick", "m-main"]);
  });

  it.each([
    ["a tool call", TOOL],
    ["reply text", ANSWER],
  ])("does not retry after %s", async (_what, script) => {
    const url = await boot({ pick: PICK, turn: failOnPick(script) });
    await run(url);
    expect(await reported()).toEqual([{ status: "failed", summary: "the turn ended in an error", model: PICK }]);
    expect(engine!.ranOn).toEqual(["m-pick"]);
  });

  it("does not retry when the pick is the default", async () => {
    const url = await boot({ pick: DEFAULT, turn: () => ({ script: [], fail: "down" }) });
    await run(url);
    expect(await reported()).toEqual([{ status: "failed", summary: "the turn ended in an error", model: DEFAULT }]);
    expect(engine!.ranOn).toEqual(["m-main"]);
  });

  it("does not retry an aborted turn", async () => {
    const url = await boot({ pick: PICK, delayMs: 150 });
    const { threadId } = await run(url);
    await fetch(`${url}/v1/threads/${encodeURIComponent(threadId)}/abort`, { method: "POST" });
    expect(await reported()).toEqual([{ status: "failed", summary: "the turn was aborted", model: PICK }]);
    expect(engine!.ranOn.length).toBeLessThanOrEqual(1);
  });

  it("resends the result without the model fields to a hub that refuses them", async () => {
    const url = await boot({ oldHub: true });
    await run(url);
    expect(await reported(2)).toEqual([
      { status: "ok", summary: "fine", model: DEFAULT },
      { status: "ok", summary: "fine" },
    ]);
  });
});
