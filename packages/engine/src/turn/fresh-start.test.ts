/** Fresh start on a real engine and sqlite store: the same writes as pi-durable's own reset, and what the next request holds. */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fauxAssistantMessage, fauxProvider, type FauxResponseStep } from "@earendil-works/pi-ai";
import { createModels, type Models } from "@earendil-works/pi-ai/models";
import { defineExtension, type Extension } from "@earendil-works/pi-durable";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { anthropicFactory } from "../providers/anthropic.js";
import { registerMemoryFlush, type MemoryFlush } from "./fresh-start.js";
import { ENGINE_CONTEXT, openWolfEngine, type EngineConversation, type WolfEngine } from "./index.js";

let dir: string;
let engines: WolfEngine[] = [];
let server: Server | undefined;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "fresh-start-"))));
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const e of engines.splice(0)) await e.close();
  server?.closeAllConnections();
  server?.close();
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const PAGE = "HANDOFF-PAGE";
const request = (requestId = "r1") => ({ requestId, page: () => PAGE, blocked: () => undefined });

function scripted(seen: unknown[] = []) {
  const faux = fauxProvider({ provider: "scripted", api: "scripted", models: [{ id: "scripted-1" }] });
  const reply: FauxResponseStep = (context) => {
    seen.push(context);
    return fauxAssistantMessage("OLD-REPLY");
  };
  faux.setResponses(Array.from({ length: 10 }, () => reply));
  const models = createModels();
  models.setProvider(faux.provider);
  return { models, model: { provider: "scripted", modelId: "scripted-1" } };
}

async function open(name: string, models: Models, extensions: Extension[] = []) {
  const engine = await openWolfEngine(join(dir, `${name}.sqlite`), { cwd: dir, models, extensions, backup: false });
  engines.push(engine);
  return engine;
}

async function close(engine: WolfEngine) {
  engines = engines.filter((e) => e !== engine);
  await engine.close();
}

async function say(engine: WolfEngine, conv: EngineConversation, input: string) {
  await conv.submit({ input, whenBusy: "reject" });
  await (await engine.harness.conversation(Number(conv.id) as never, ENGINE_CONTEXT))!.waitForIdle(ENGINE_CONTEXT);
}

const resets = async (engine: WolfEngine, conv: EngineConversation) => {
  const page = await (await engine.harness.conversation(Number(conv.id) as never, ENGINE_CONTEXT))!.entries({}, 100, undefined, ENGINE_CONTEXT);
  return page.items.filter((e) => e.kind === "pi.reset").length;
};

/** Every row of every table, JSON columns parsed. */
function dump(path: string): Record<string, unknown> {
  const db = new DatabaseSync(path, { readOnly: true });
  const parse = (v: unknown) => {
    if (v instanceof Uint8Array) v = Buffer.from(v).toString("utf8");
    if (typeof v !== "string" || !/^[[{"]/.test(v)) return v;
    try {
      return JSON.parse(v);
    } catch {
      return v;
    }
  };
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[];
  const out = Object.fromEntries(
    tables.map(({ name }) => [
      name,
      db
        .prepare(`SELECT * FROM "${name}"`)
        .all()
        .map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, parse(v)]))),
    ]),
  );
  db.close();
  return out;
}

/** The paths at which two dumps differ, with both values. */
function differences(a: unknown, b: unknown, path = ""): [string, unknown, unknown][] {
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].flatMap((k) => differences((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`));
  }
  return Object.is(a, b) ? [] : [[path, a, b]];
}

describe("fresh start", () => {
  it("writes what pi-durable's own reset writes, and the next request is the same", async () => {
    // A fixed clock: every timestamp matches, so only ids and what the request id adds can differ.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-01T00:00:00Z") });
    const run = async (name: string, reset: (engine: WolfEngine, conv: EngineConversation) => Promise<void>) => {
      const seen: unknown[] = [];
      const { models, model } = scripted(seen);
      let engine = await open(name, models);
      let conv = await engine.conversations.root({ model });
      await say(engine, conv, "OLD-QUESTION");
      const session = await engine.conversations.providerSessionId(conv.id);
      await reset(engine, conv);
      expect(session).toBeDefined();
      expect(await engine.conversations.providerSessionId(conv.id)).toBe(session);
      await close(engine);
      const written = dump(join(dir, `${name}.sqlite`));
      engine = await open(name, models);
      conv = await engine.conversations.root({ model });
      await say(engine, conv, "next");
      await close(engine);
      return { written, next: seen.at(-1) };
    };
    const library = await run("library", async (engine, conv) => {
      await (await engine.harness.conversation(Number(conv.id) as never, ENGINE_CONTEXT))!.reset(PAGE, ENGINE_CONTEXT);
    });
    const ours = await run("ours", (_engine, conv) => conv.freshStart(request()));

    // Every field allowed to differ, named. Anything else, such as a field a later pi-durable reset adds, fails.
    const allowed = [
      // Ours only: the request id that makes a repeat clear once.
      /^\.submissions\.\d+\.request_id$/,
      /^\.submissions\.\d+\.record\.requestId$/,
      // A time: how long the scripted model call took.
      /^\.entries\.\d+\.record\.model\.\d+\.durationMs$/,
      // Drawn at random per conversation, so the two runs differ; each run checks above that its reset keeps its own.
      /\.sessionId$/,
    ];
    const found = differences(library.written, ours.written);
    expect(found.filter(([path]) => !allowed.some((a) => a.test(path)))).toEqual([]);
    expect(found.filter(([path]) => /request_?id$/i.test(path)).map(([, a, b]) => [a, b])).toEqual([
      [null, "fresh-start:r1"],
      [undefined, "fresh-start:r1"],
    ]);
    console.info("differs:", found.map(([path]) => path).join(" "));
    expect(JSON.stringify(ours.next)).toBe(JSON.stringify(library.next));
    expect(JSON.stringify(ours.next)).not.toContain("OLD-");
  });

  it("sends the anthropic provider no old text after the clear", async () => {
    const bodies: string[] = [];
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        bodies.push(body);
        const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
        res.writeHead(200, { "content-type": "text/event-stream" });
        const usage = { input_tokens: 1, output_tokens: 1 };
        send("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [], usage } });
        send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
        send("content_block_delta", { index: 0, delta: { type: "text_delta", text: "OLD-REPLY" } });
        send("content_block_stop", { index: 0 });
        send("message_delta", { delta: { stop_reason: "end_turn" }, usage });
        send("message_stop", {});
        res.end();
      });
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const env = { WOLFPACK_ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
    const models = createModels();
    models.setProvider(anthropicFactory({ cwd: dir, env }).provider);
    const model = { provider: "anthropic", modelId: "claude-haiku-5-5" };
    const engine = await open("anthropic", models);
    const conv = await engine.conversations.root({ model, instructions: "FIXED-PART" });
    await say(engine, conv, "OLD-QUESTION");
    await conv.freshStart(request());
    await say(engine, conv, "next");

    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toContain(PAGE);
    expect(bodies[1]).toContain("FIXED-PART");
    expect(bodies[1]).not.toContain("OLD-");
  });

  // The fixed part is about 10,000 tokens and everything else a few dozen.
  it("counts the fixed part once on the context ring: after a clear, after the next turn and after two clears", async () => {
    const { models, model } = scripted();
    const engine = await open("ring", models);
    const conv = await engine.conversations.root({ model, instructions: "F".repeat(40_000) });
    const expectOnce = async () => {
      const { tokens } = await conv.contextStats();
      expect(tokens).toBeGreaterThan(9_000);
      expect(tokens).toBeLessThan(15_000);
    };
    await say(engine, conv, "OLD-QUESTION");
    await conv.freshStart(request("r1"));
    await expectOnce();
    await say(engine, conv, "next");
    await expectOnce();
    await conv.freshStart(request("r2"));
    await conv.freshStart(request("r3"));
    await expectOnce();
  });

  it("refuses and writes nothing while input is queued with no turn running", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const faux = fauxProvider({ provider: "scripted", api: "scripted", models: [{ id: "scripted-1" }] });
    faux.setResponses([async () => (await held, fauxAssistantMessage("late"))]);
    const models = createModels();
    models.setProvider(faux.provider);
    const engine = await open("queued", models);
    const conv = await engine.conversations.root({ model: { provider: "scripted", modelId: "scripted-1" } });
    const raw = (await engine.harness.conversation(Number(conv.id) as never, ENGINE_CONTEXT))!;
    await conv.submit({ input: "long", whenBusy: "reject" });
    // A write queued behind a turn stays in the inbox when that turn is stopped.
    await raw.submit({ type: "write", entry: { kind: "test.note", model: [{ role: "user", content: "kept", timestamp: 0 }] } }, ENGINE_CONTEXT);
    await conv.abort();
    release();
    await raw.waitForIdle(ENGINE_CONTEXT);
    await expect(conv.freshStart(request())).rejects.toMatchObject({ reason: "busy" });
    expect(await resets(engine, conv)).toBe(0);
  });

  const flushing = (flush: MemoryFlush) => {
    const extension = defineExtension({ name: "test-flush" });
    registerMemoryFlush(extension, flush);
    return extension;
  };

  it("clears once for a request id, also after a restart", async () => {
    let flushes = 0;
    const extensions = [flushing(async () => void flushes++)];
    const { models, model } = scripted();
    let engine = await open("once", models, extensions);
    let conv = await engine.conversations.root({ model });
    await say(engine, conv, "hello");
    await Promise.all([conv.freshStart(request()), conv.freshStart(request())]);
    await close(engine);
    engine = await open("once", models, extensions);
    conv = await engine.conversations.root({ model });
    const before = flushes;
    await conv.freshStart(request());
    expect(await resets(engine, conv)).toBe(1);
    expect(flushes).toBe(before);
  });

  it("refuses and writes nothing on a failing flush", async () => {
    const { models, model } = scripted();
    const engine = await open("refused", models, [flushing(() => Promise.reject(new Error("disk full")))]);
    const conv = await engine.conversations.root({ model });
    await say(engine, conv, "hello");
    await expect(conv.freshStart(request())).rejects.toMatchObject({ reason: "memory", message: "Your wolf's memory couldn't be saved yet. Try again." });
    expect(await resets(engine, conv)).toBe(0);
  });

  it("refuses and writes nothing when the provider session is not dropped within 30 s", async () => {
    const { models, model } = scripted();
    const engine = await open("hung", models);
    const conv = await engine.conversations.root({ model });
    await say(engine, conv, "hello");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let asked = false;
    const dropSession = () => new Promise<void>(() => void (asked = true));
    let outcome: unknown;
    void conv.freshStart({ ...request(), dropSession }).then(
      () => (outcome = "cleared"),
      (e) => (outcome = e),
    );
    while (!asked) await new Promise((r) => setImmediate(r));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(outcome).toMatchObject({ reason: "session", message: "The old conversation couldn't be removed. Try again." });
    expect(await resets(engine, conv)).toBe(0);
  });
});
