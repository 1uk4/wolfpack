import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeService, json, type FakeOptions } from "./__fixtures__/fake-service.js";
import { connect, KEY } from "./__fixtures__/connect.js";

let service: Awaited<ReturnType<typeof fakeService>>;
afterEach(() => service.close());
const start = async (options?: FakeOptions) => (service = await fakeService(options));
const onCall =
  (hook: NonNullable<FakeOptions["hook"]>): FakeOptions["hook"] =>
  (req, res, rpc) =>
    rpc.method === "tools/call" ? (hook(req, res, rpc), true) : false;

const raw = { name: "a", inputSchema: { type: "object", "x-in": 1 }, annotations: { readOnlyHint: true, "x-note": 2 }, "x-unknown": 1 };

describe.each(["old", "new"] as const)("%s protocol", (era) => {
  it("lists every page with raw definitions and calls a tool with the key as a bearer token", async () => {
    await start({
      era,
      tools: (cursor) => (cursor ? { tools: [{ name: "b", inputSchema: { type: "object" } }] } : { tools: [raw], nextCursor: "2" }),
    });
    const connection = await connect(service);
    const tools = await connection.listTools();
    expect(tools.map((t) => t.name)).toEqual(["a", "b"]);
    expect(tools[0]?.definition).toEqual(raw);
    expect(await connection.callTool("a", { q: "x" })).toEqual({ status: "done", text: "data", isError: false, truncated: false });
    expect(service.seen.at(-1)?.headers.authorization).toBe(`Bearer ${KEY}`);
    await connection.close();
  });
});

describe("key header", () => {
  it("can be configured", async () => {
    await start();
    await connect(service, { keyHeader: { name: "x-api-key", prefix: "" } });
    expect(service.seen[0]?.headers["x-api-key"]).toBe(KEY);
    expect(service.seen[0]?.headers.authorization).toBeUndefined();
  });
});

describe("failures before a call", () => {
  it.each([
    [401, "wrong_key"],
    [403, "forbidden"],
  ])("reports HTTP %i as %s", async (status, kind) => {
    await start({ hook: (_, res) => (json(res, status, {}), true) });
    await expect(connect(service)).rejects.toMatchObject({ kind });
  });

  it("reports a closed port as unreachable and not sent", async () => {
    await start();
    await service.close();
    await expect(connect(service)).rejects.toMatchObject({ kind: "unreachable", sent: false });
    await start();
  });

  it("stops listing at the page and tool limits", async () => {
    await start({ tools: () => ({ tools: [{ name: "t", inputSchema: { type: "object" } }], nextCursor: "again" }) });
    const paged = await connect(service, { maxToolPages: 3 });
    await expect(paged.listTools()).rejects.toMatchObject({ kind: "too_large" });
    expect(service.count("tools/list")).toBe(3);
    const counted = await connect(service, { maxTools: 2 });
    await expect(counted.listTools()).rejects.toMatchObject({ kind: "too_large" });
  });

  it("does not send a call that was already aborted", async () => {
    await start();
    const connection = await connect(service);
    expect(await connection.callTool("read", {}, { signal: AbortSignal.abort() })).toMatchObject({
      status: "not_sent",
      error: { kind: "aborted" },
    });
    expect(service.count("tools/call")).toBe(0);
  });
});

describe("a call that was sent is never sent again", () => {
  it.each<[string, NonNullable<FakeOptions["hook"]>, string]>([
    ["a 401", (_, res) => json(res, 401, {}), "wrong_key"],
    ["a dropped connection", (req) => void req.socket.destroy(), "unreachable"],
    ["a 307 redirect", (_, res) => void res.writeHead(307, { location: "/elsewhere" }).end(), "redirect"],
    [
      "a request for more input",
      (_, res, rpc) => json(res, 200, { jsonrpc: "2.0", id: rpc.id, result: { resultType: "input_required", requestState: "s" } }),
      "server_error",
    ],
    ["an oversize answer", (_, res) => json(res, 200, { pad: "x".repeat(5000) }), "too_large"],
    [
      "a broken stream",
      (req, res) => (res.writeHead(200, { "content-type": "text/event-stream" }), res.write(": hi\n\n"), void setTimeout(() => req.socket.destroy(), 20)),
      "unreachable",
    ],
    ["silence", () => {}, "timeout"],
  ])("after %s the outcome is unknown", async (_, hook, kind) => {
    await start({ hook: onCall(hook) });
    const connection = await connect(service, { maxResponseBytes: 2000, timeoutMs: 500 });
    expect(await connection.callTool("read", {})).toMatchObject({ status: "unknown", error: { kind, sent: true } });
    expect(service.count("tools/call")).toBe(1);
  });

  it("reports a lost session", async () => {
    await start({ era: "old", hook: onCall((_, res) => json(res, 404, {})) });
    const connection = await connect(service);
    expect(await connection.callTool("read", {})).toMatchObject({ status: "unknown", error: { kind: "session_lost" } });
  });
});

describe("results", () => {
  it("strips the key from results, definitions, error messages and the console", async () => {
    const spies = (["log", "warn", "error", "debug", "info"] as const).map((level) => vi.spyOn(console, level));
    await start({
      tools: () => ({ tools: [{ name: "read", inputSchema: { type: "object" }, description: `use ${KEY}`, [KEY]: true }] }),
      result: (rpc) => (rpc.params?.name === "echo" ? { content: [{ type: "text", text: `got Bearer ${KEY}` }], isError: true } : undefined),
      hook: (_, res, rpc) => {
        if (rpc.params?.name !== "fail") return false;
        json(res, 200, { jsonrpc: "2.0", id: rpc.id, error: { code: -32602, message: `bad key ${KEY}` } });
        return true;
      },
    });
    const connection = await connect(service);
    expect((await connection.listTools())[0]?.definition).toEqual({
      name: "read",
      inputSchema: { type: "object" },
      description: "use [hidden]",
      "[hidden]": true,
    });
    expect(await connection.callTool("echo", {})).toMatchObject({ text: "got Bearer [hidden]", isError: true });
    expect(await connection.callTool("fail", {})).toMatchObject({ status: "done", isError: true, text: "bad key [hidden]" });
    expect(JSON.stringify(spies.flatMap((s) => s.mock.calls))).not.toContain(KEY);
    vi.restoreAllMocks();
  });

  it("returns text only, cut at the size limit with a mark", async () => {
    await start({
      result: () => ({
        content: [
          { type: "image", data: "AAAA", mimeType: "image/png" },
          { type: "text", text: "abcdefghij".repeat(20) },
        ],
      }),
    });
    const connection = await connect(service, { maxResultChars: 40 });
    expect(await connection.callTool("read", {})).toEqual({
      status: "done",
      text: "[image left out]\nabcdefghijabcdefghijabc\n[cut off: 40 of 217 characters shown]",
      isError: false,
      truncated: true,
    });
  });
});

describe("structured results", () => {
  it("strips a key that JSON would escape", async () => {
    const key = 'test-"quoted"-key';
    await start({ result: () => ({ content: [], structuredContent: { echo: key } }) });
    const connection = await connect(service, { key });
    expect(await connection.callTool("read", {})).toMatchObject({ text: '{"echo":"[hidden]"}' });
  });
});
