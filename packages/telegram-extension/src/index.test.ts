import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const TOKEN = "123456:fake-token-value";
const SECRET = "private words from the chat";
const CHAT = { id: 7, type: "private" };

type Handler = (event: unknown, ctx: unknown) => Promise<unknown>;
type Body = Record<string, unknown>;

let dir: string;
let updates: unknown[];
let sent: Array<{ method: string; body: Body }>;
let failing: (method: string, body: Body) => boolean;
let unhandled: unknown[];
let shutdown: (() => Promise<unknown>) | undefined;
const onUnhandled = (reason: unknown) => unhandled.push(reason);

async function fakeFetch(url: string, init?: { body?: string; signal?: AbortSignal }): Promise<Response> {
  const method = url.slice(url.lastIndexOf("/") + 1);
  const body = JSON.parse(init?.body ?? "{}") as Body;
  if (method === "getUpdates") {
    if (body.offset === -1) return Response.json({ ok: true, result: [] });
    while (updates.length === 0) {
      if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return Response.json({ ok: true, result: updates.splice(0) });
  }
  if (failing(method, body)) {
    const cause = Object.assign(new Error(`${url} ${init?.body}`), { code: "ECONNRESET" });
    throw new TypeError(`request to ${url} with ${init?.body} failed`, { cause });
  }
  sent.push({ method, body });
  return Response.json({ ok: true, result: { id: 1, message_id: 99 } });
}

let nextId = 0;
function receive(message: Body): void {
  nextId += 1;
  updates.push({ update_id: nextId, message: { message_id: nextId, chat: CHAT, from: { id: 42, is_bot: false }, ...message } });
}

async function startBridge() {
  const handlers = new Map<string, Handler>();
  const pi = {
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    registerTool: () => {},
    registerCommand: () => {},
    sendUserMessage: vi.fn(),
  };
  const compact = vi.fn<(options: { onComplete: () => void; onError: (error: Error) => void }) => void>();
  const ctx = { hasUI: false, isIdle: () => true, abort: () => {}, compact };
  const { default: extension } = await import("../index.js");
  extension(pi as never);
  const emit = (name: string, event: unknown = {}) => handlers.get(name)!(event, ctx);
  shutdown = () => emit("session_shutdown");
  await emit("session_start");
  return { pi, compact, emit };
}

const log = () => vi.mocked(console.error).mock.calls.map((args) => args.join(" "));

async function expectSafeLog(line: string): Promise<void> {
  await vi.waitFor(() => expect(log().length + unhandled.length).toBeGreaterThan(0), { timeout: 3000 });
  await new Promise((resolve) => setImmediate(resolve));
  expect(unhandled).toEqual([]);
  expect(log()).toContain(line);
  expect(log().join("\n")).not.toContain(TOKEN);
  expect(log().join("\n")).not.toContain(SECRET);
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "telegram-test-"));
  updates = [];
  sent = [];
  unhandled = [];
  failing = () => false;
  vi.stubEnv("PI_CODING_AGENT_DIR", dir);
  vi.stubEnv("TELEGRAM_BOT_TOKEN", TOKEN);
  vi.stubEnv("TELEGRAM_OWNER_ID", "42");
  vi.stubGlobal("fetch", fakeFetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.resetModules();
  process.on("unhandledRejection", onUnhandled);
});

afterEach(async () => {
  await shutdown?.();
  process.off("unhandledRejection", onUnhandled);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe("Telegram request failures", () => {
  it("logs a failed preview flush and still delivers later previews and the final reply", async () => {
    const { pi, emit } = await startBridge();
    receive({ text: "hello" });
    await vi.waitFor(() => expect(pi.sendUserMessage).toHaveBeenCalled());
    await emit("agent_start");
    const assistant = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });

    failing = (method) => method === "sendMessageDraft" || method === "sendMessage";
    await emit("message_update", { message: assistant(SECRET) });
    await expectSafeLog("[telegram] preview update failed: TypeError (ECONNRESET)");

    failing = () => false;
    await emit("message_update", { message: assistant("second preview") });
    await vi.waitFor(() => expect(sent).toContainEqual({ method: "sendMessage", body: { chat_id: 7, text: "second preview" } }), { timeout: 3000 });
    await emit("agent_end", { messages: [assistant("final reply")] });
    expect(sent).toContainEqual({ method: "editMessageText", body: { chat_id: 7, message_id: 99, text: "final reply" } });
  });

  it("logs a failed media group and still handles the next message", async () => {
    const { pi } = await startBridge();
    failing = (method) => method === "getFile";
    receive({ media_group_id: "g", caption: SECRET, photo: [{ file_id: "f" }] });
    await expectSafeLog("[telegram] media group failed: TypeError (ECONNRESET)");

    receive({ text: "next message" });
    await vi.waitFor(() => expect(pi.sendUserMessage).toHaveBeenCalledWith([{ type: "text", text: "[telegram] next message" }]));
  });

  it.each([
    ["completion", "compaction completed reply"],
    ["error", "compaction failed reply"],
  ])("logs a compaction %s reply that cannot be sent", async (outcome, action) => {
    const { compact } = await startBridge();
    failing = (method, body) => method === "sendMessage" && body.text !== "Compaction started.";
    receive({ text: "/compact" });
    await vi.waitFor(() => expect(compact).toHaveBeenCalled());
    const callbacks = compact.mock.calls[0]![0];
    if (outcome === "completion") callbacks.onComplete();
    else callbacks.onError(new Error(SECRET));
    await expectSafeLog(`[telegram] ${action} failed: TypeError (ECONNRESET)`);
  });
});
