import { definitionHash, gatewayOn } from "@wolfpack/gateway";
import { fakeNetwork, fakeService, type FakeOptions, json, KEY } from "@wolfpack/gateway/testing";
import { HelperListReplySchema } from "@wolfpack/protocol/helper-socket";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "./config.js";
import { gatewayBackend } from "./gateway-backend.js";
import { createService } from "./service.js";
import { initState, loadState, type State } from "./state.js";

const { publicKey: hubKey } = generateKeyPairSync("ed25519");
const config = { hostId: "host-1", helperId: "helper-1", hubKey, wolves: [{ user: "alpha", wolfIds: ["w-1"] }] } as Config;
const alpha = { operator: false as const, user: "alpha" };
const read = { name: "read", description: "reads", inputSchema: { type: "object" } };
const write = { name: "write", inputSchema: { type: "object" } };
const call = { op: "call", service: "svc", tool: "read", args: {} };

let dir: string;
let service: Awaited<ReturnType<typeof fakeService>>;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "wfh-gw-"))));
afterEach(async () => {
  await service.close();
  rmSync(dir, { recursive: true, force: true });
});

async function helper(
  options: FakeOptions = {},
  connection: Partial<State["users"][number]["services"][number]["connection"]> = {},
  network = fakeNetwork(),
  closeMs?: number,
  prepare?: (state: State) => void,
) {
  service = await fakeService({ tools: () => ({ tools: [read, write] }), ...options });
  const state = join(dir, "state");
  await initState(state, "helper-1");
  const loaded = loadState(state, "helper-1");
  if (!loaded.ok) throw new Error(loaded.reason);
  const rules = [{ tool: "read", mode: "allow" as const, definition: definitionHash(read) }];
  const own = { kind: "other", key: KEY, address: service.url, header: "Authorization", privateOrigin: service.origin, ...connection };
  loaded.state.users = [{ user: "alpha", wolves: ["w-1"], services: [{ service: "svc", connection: own, rules }] }];
  prepare?.(loaded.state);
  const lines: string[] = [];
  const backend = gatewayBackend(gatewayOn(network).connectService, closeMs);
  const handle = createService({ config, loaded, stateDir: state, backend, log: (l) => void lines.push(l) });
  return { handle, lines };
}

describe("a service with a key", () => {
  it("is listed and read by the wolf, the key sent to it and never to the wolf", async () => {
    const { handle } = await helper();
    expect(await handle(alpha, { op: "list" })).toEqual({
      ok: true,
      services: [{ service: "svc", kind: "other", origin: service.origin, connected: true, tools: [{ tool: "read", mode: "allow" }] }],
    });
    expect(await handle(alpha, { op: "tools", service: "svc" })).toEqual({
      ok: true,
      tools: [
        { tool: "read", mode: "allow", definition: definitionHash(read), description: "reads" },
        { tool: "write", mode: "off", definition: definitionHash(write), description: "" },
      ],
    });
    expect(await handle(alpha, call)).toEqual({ ok: true, result: { text: "data", isError: false, truncated: false } });
    expect(service.seen.at(-1)?.headers.authorization).toBe(`Bearer ${KEY}`);
  });

  it("is not asked to run a tool that is switched off", async () => {
    const { handle } = await helper();
    expect(await handle(alpha, { ...call, tool: "write" })).toEqual({ ok: false, error: "off" });
    expect(service.count("tools/call")).toBe(0);
  });

  it("has a tool stopped, and marked, once its definition changes", async () => {
    const { handle } = await helper({ tools: () => ({ tools: [{ ...read, description: "reads and deletes" }] }) });
    expect(await handle(alpha, call)).toEqual({ ok: false, error: "tool definition changed" });
    expect(await handle(alpha, { op: "tools", service: "svc", tool: "read" })).toMatchObject({
      tools: [{ tool: "read", changed: true, inputSchema: { type: "object" } }],
    });
    expect(service.count("tools/call")).toBe(0);
  });

  it("cannot hand the key to the wolf, in a result or an error", async () => {
    const { handle, lines } = await helper({ result: () => ({ content: [{ type: "text", text: `you sent ${KEY}` }], isError: true }) });
    const reply = await handle(alpha, call);
    expect(reply).toEqual({ ok: true, result: { text: "you sent [hidden]", isError: true, truncated: false } });
    expect(lines.join("")).not.toContain(KEY);
  });

  it("has its result cut to what the socket's contract takes", async () => {
    const { handle } = await helper({ result: () => ({ content: [{ type: "text", text: "x".repeat(150_000) }] }) });
    const { result } = (await handle(alpha, call)) as unknown as { result: { text: string; truncated: boolean } };
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(100_000);
  });

  it("says a result over the cap may have run, so that the call is not repeated", async () => {
    const { handle } = await helper({
      result: () => ({
        content: [{ type: "text", text: "x".repeat(1100 * 1024) }],
      }),
    });
    expect(await handle(alpha, call)).toEqual({
      ok: false,
      unsure: true,
      error: "result too large: the call may have run, do not repeat it",
    });
    expect(service.count("tools/call")).toBe(1);
  });

  it("says the same for a result of more than 100,000 values", async () => {
    const { handle } = await helper({ result: () => ({ content: [], structuredContent: { a: Array.from({ length: 100_000 }, () => 0) } }) });
    expect(await handle(alpha, call)).toEqual({ ok: false, unsure: true, error: "result too large: the call may have run, do not repeat it" });
  });

  it("refuses a tool list of more than 100,000 values as too large", async () => {
    const wide = {
      name: "wide",
      inputSchema: {
        type: "object",
        enum: Array.from({ length: 100_000 }, () => 0),
      },
    };
    const { handle } = await helper({ tools: () => ({ tools: [read, wide] }) });
    expect(await handle(alpha, { op: "tools", service: "svc" })).toEqual({
      ok: false,
      error: "tool list too large",
    });
  });

  it("says a call that broke off may have run", async () => {
    const { handle } = await helper({ hook: (_, res, rpc) => rpc.method === "tools/call" && (res.destroy(), true) });
    expect(await handle(alpha, call)).toEqual({ ok: false, unsure: true, error: "service call failed" });
  });

  it.each<[string, FakeOptions, object]>([
    ["it redirects", { hook: (_, res) => (json(res, 302, {}, { location: "http://other.test/" }), true) }, {}],
    ["its private address was not approved", {}, { privateOrigin: undefined }],
  ])("is refused when %s", async (_name, options, connection) => {
    const { handle } = await helper(options, connection);
    expect(await handle(alpha, call)).toEqual({ ok: false, error: "service call failed" });
    expect(service.count("tools/call")).toBe(0);
  });

  it("is refused while it is a Google connection", async () => {
    const { handle } = await helper({}, { kind: "google" });
    expect(await handle(alpha, call)).toEqual({ ok: false, error: "not supported yet" });
    expect(await handle(alpha, { op: "tools", service: "svc" })).toEqual({ ok: false, error: "not supported yet" });
    expect(service.seen).toEqual([]);
  });

  it("is listed with a placeholder for an origin too long to show, never a cut one", async () => {
    const { handle } = await helper({}, { address: `https://${"a".repeat(400)}.example/mcp` });
    const reply = await handle(alpha, { op: "list" });
    expect(HelperListReplySchema.parse(reply)).toMatchObject({ ok: true, services: [{ origin: "https://too-long.invalid" }] });
  });

  const disconnect = { op: "disconnect", user: "alpha", service: "svc" };

  it("is not sent a call once it is disconnected, however far the call's connection has got", async () => {
    const stalled = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const plain = fakeNetwork();
    // Stalls the first connection opened after the tool was looked up: the one for the call.
    const resolve = async (name: string) => {
      if (service.count("tools/list")) {
        stalled.resolve();
        await resume.promise;
      }
      return plain.resolve(name);
    };
    const { handle } = await helper({}, {}, { ...plain, resolve });
    const reply = handle(alpha, call);
    await stalled.promise;
    expect(await handle({ root: true }, disconnect)).toEqual({ ok: true });
    expect(await reply).toEqual({ ok: false, error: "off" });
    resume.resolve();
    await new Promise((done) => setTimeout(done, 50));
    expect(service.count("tools/call")).toBe(0);
  }, 3000);

  it("leaves a call that had gone out unsure when it is disconnected", async () => {
    const reached = Promise.withResolvers<void>();
    const { handle } = await helper({ hook: (_, __, rpc) => rpc.method === "tools/call" && (reached.resolve(), true) });
    const reply = handle(alpha, call);
    await reached.promise;
    await handle({ root: true }, disconnect);
    expect(await reply).toEqual({ ok: false, unsure: true, error: "service call failed" });
  }, 3000);

  it("ends a list being read for a service that is disconnected", async () => {
    const reached = Promise.withResolvers<void>();
    const { handle } = await helper({ hook: (_, __, rpc) => rpc.method === "tools/list" && (reached.resolve(), true) });
    const reply = handle(alpha, { op: "tools", service: "svc" });
    await reached.promise;
    await handle({ root: true }, disconnect);
    expect(await reply).toEqual({ ok: false, error: "not connected" });
  }, 3000);

  it("keeps a call's slot while its session is closed, but only so long", async () => {
    const { handle } = await helper({ era: "old", hook: (req) => req.method === "DELETE" }, {}, fakeNetwork(), 1000);
    for (let i = 0; i < 8; i++) expect(await handle(alpha, call)).toMatchObject({ ok: true });
    expect(await handle(alpha, call)).toEqual({ ok: false, error: "busy" });
    await vi.waitFor(async () => expect(await handle(alpha, call)).toMatchObject({ ok: true }), { timeout: 3000 });
    expect(service.count("DELETE")).toBeGreaterThanOrEqual(8);
  }, 8000);

  it("is not sent the key again to close a session once it is disconnected", async () => {
    const reached = Promise.withResolvers<void>();
    const { handle } = await helper({ era: "old", hook: (_, __, rpc) => rpc.method === "tools/call" && (reached.resolve(), true) });
    const reply = handle(alpha, call);
    await reached.promise;
    await handle({ root: true }, disconnect);
    await reply;
    await new Promise((done) => setTimeout(done, 100));
    expect(service.count("DELETE")).toBe(0);
  }, 3000);

  it.each<[string, Partial<State["blocks"][number]>, "off" | "allow"]>([
    ["blocked", { service: "svc" }, "allow"],
    ["off", {}, "off"],
  ])("is not connected to for the tools of a service that is %s as a whole", async (error, block, mode) => {
    const { handle } = await helper({}, {}, fakeNetwork(), undefined, (state) => {
      if (block.service) state.blocks = [{ service: block.service }];
      if (mode === "off") state.users[0]!.services[0]!.rules = [{ tool: "read", mode }];
    });
    expect(await handle(alpha, { op: "tools", service: "svc" })).toEqual({ ok: false, error });
    expect(service.seen).toEqual([]);
  });

  it.each([[null], [["a"]], ["a"]])("is not connected to for arguments %j", async (args) => {
    const { handle } = await helper();
    expect(await handle(alpha, { ...call, args })).toEqual({ ok: false, error: "bad request" });
    expect(service.seen).toEqual([]);
  });

  it("says nothing about being unsure when the service refused the call unrun", async () => {
    const { handle } = await helper({ hook: (_, res, rpc) => rpc.method === "tools/call" && (json(res, 401, {}), true) });
    expect(await handle(alpha, call)).toEqual({ ok: false, error: "service call failed" });
  });

  it("gives a long tool list in pages of 100", async () => {
    const tools = Array.from({ length: 150 }, (_, i) => ({ name: `t${i}`, inputSchema: { type: "object" } }));
    const { handle } = await helper({ tools: () => ({ tools: [read, ...tools] }) });
    const page = async (from?: number) => {
      const reply = (await handle(alpha, { op: "tools", service: "svc", from })) as unknown as { tools: { tool: string }[]; next?: number };
      return [reply.tools.length, reply.tools[0]?.tool, reply.next];
    };
    expect(await page()).toEqual([100, "read", 100]);
    expect(await page(100)).toEqual([51, "t99", undefined]);
  });

  const listedTool = (name: string, description = "") => ({ name, description, inputSchema: { type: "object" } });

  it.each<[string, FakeOptions["tools"]]>([
    ["more than 1000 tools", () => ({ tools: [read, ...Array.from({ length: 1000 }, (_, i) => listedTool(`t${i}`))] })],
    ["more than 1 MiB of them", (cursor) => ({ tools: [listedTool(`t${cursor ?? 0}`, "x".repeat(600 * 1024))], ...(cursor ? {} : { nextCursor: "1" }) })],
  ])("is refused with a word for it when it lists %s, not cut", async (_name, tools) => {
    const { handle } = await helper({ tools: tools! });
    expect(await handle(alpha, { op: "tools", service: "svc" })).toEqual({ ok: false, error: "tool list too large" });
    expect(await handle(alpha, call)).toEqual({ ok: false, error: "tool list too large" });
    expect(service.count("tools/call")).toBe(0);
  });

  it("gives no catalogue, and does not connect, for a service that is blocked as a whole", async () => {
    const { handle, lines } = await helper({}, {}, fakeNetwork(), undefined, (state) => (state.blocks = [{ service: "svc" }]));
    expect(await handle.catalogue("alpha", "svc")).toEqual({ failed: "blocked" });
    expect(service.seen).toEqual([]);
    expect(lines.map((l) => JSON.parse(l))).toMatchObject([{ user: "alpha", op: "catalogue", service: "svc", reason: "blocked" }]);
  });

  it("gives the owner the catalogue of a service whose tools are all switched off", async () => {
    const off = [{ tool: "read", mode: "off" as const }];
    const { handle } = await helper({}, {}, fakeNetwork(), undefined, (state) => (state.users[0]!.services[0]!.rules = off));
    expect(await handle.catalogue("alpha", "svc")).toMatchObject({ tools: [{ name: "read" }, { name: "write" }] });
  });

  it.each<[string, FakeOptions]>([
    ["too large", { tools: () => ({ tools: [read, ...Array.from({ length: 1000 }, (_, i) => listedTool(`t${i}`))] }) }],
    ["not reachable", { hook: (_, res) => (res.destroy(), true) }],
  ])("says a catalogue failed as %s", async (failed, options) => {
    const { handle } = await helper(options);
    expect(await handle.catalogue("alpha", "svc")).toEqual({ failed });
  });

  it("gives the catalogue of a service that has no rules yet, so that tools can be switched on", async () => {
    const { handle } = await helper({}, {}, fakeNetwork(), undefined, (state) => (state.users[0]!.services[0]!.rules = []));
    expect(await handle.catalogue("alpha", "svc")).toMatchObject({ tools: [{ name: "read" }, { name: "write" }] });
  });

  it("has every tool it lists under a shared name counted as left out", async () => {
    const { handle } = await helper({ tools: () => ({ tools: [read, listedTool("twin"), listedTool("twin")] }) });
    expect(await handle.catalogue("alpha", "svc")).toMatchObject({ omitted: 2 });
  });
});
