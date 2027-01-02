import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolContext, ToolResult } from "@wolfpack/engine/extension";
import {
  HelperCallReplySchema,
  HelperListReplySchema,
  HelperRequestSchema,
  HelperToolsReplySchema,
  type HelperRequest,
} from "@wolfpack/protocol/helper-socket";
import type { Connections } from "@wolfpack/connections";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHelperAccess } from "./helper-access.js";
import { createHelperAsks } from "./helper-asks.js";
import { createServiceToolsExtension } from "./tools.js";

const HASH = "a".repeat(64);
const inputSchema = { type: "object", properties: { q: { type: "string" } } };

let dir: string;
let socketPath: string;
let server: net.Server | undefined;
let asked: HelperRequest[];
/** `drop` closes the connection without a reply. */
let onCall: () => object | "drop";
let mode: "off" | "allow" | "ask";
let kind: string;
let open: net.Socket[];
/** A reply in place of the usual one: `hang` never answers, a string goes out as it is. */
let instead: (request: HelperRequest) => object | string | undefined;
let localCalls: number;

const listReply = () => ({
  ok: true,
  services: [{ service: "cn-h", kind, origin: "https://svc.test", connected: true, tools: [{ tool: "read", mode }] }],
});

async function startHelper(): Promise<void> {
  server = net.createServer((c) => {
    open.push(c);
    c.on("error", (e: NodeJS.ErrnoException) => {
      if (e.code !== "EPIPE" && e.code !== "ECONNRESET") throw e;
    });
    c.once("data", (data) => {
      const request = HelperRequestSchema.parse(JSON.parse(data.toString("utf8")));
      asked.push(request);
      const other = instead(request);
      if (other === "hang") return;
      if (typeof other === "string") return void c.end(other);
      if (other) return void c.end(`${JSON.stringify(other)}\n`);
      let reply: object | "drop";
      if (request.op === "list") reply = HelperListReplySchema.parse(listReply());
      else if (request.op === "tools")
        reply = HelperToolsReplySchema.parse({ ok: true, tools: [{ tool: "read", mode, definition: HASH, description: "Reads things.", inputSchema }] });
      else reply = onCall();
      if (reply === "drop") return void c.destroy();
      if (request.op === "call") HelperCallReplySchema.parse(reply);
      c.end(`${JSON.stringify(reply)}\n`);
    });
  });
  await new Promise<void>((done) => server!.listen(socketPath, done));
}

/** A connection of the wolf's own, under `id`. */
const local = (id: string) => ({
  connection: (asked: string) => (asked === id ? { origin: "https://own.test" } : undefined),
  omitted: () => 0,
  tools: async () => [{ name: "read", hash: HASH, definition: { name: "read", description: "Reads things.", inputSchema } }],
  call: async () => {
    localCalls++;
    return { status: "done", text: "own-key", isError: false, truncated: false };
  },
});
const hubLists = (id: string, blocks: object[] = []) => ({ connections: [{ id, service: "other", allow: [{ tool: "read", hash: HASH }] }], blocks });

function wolf(hubRules: unknown = { connections: [], blocks: [] }, o: { own?: string; signal?: AbortSignal; limits?: object } = {}) {
  const helper = createHelperAccess({ socketPath, limits: { retryMs: [1, 1], ...o.limits } });
  const ext = createServiceToolsExtension({
    wolf: "w1",
    services: (o.own ? local(o.own) : { connection: () => undefined }) as unknown as Connections,
    hub: { rules: async () => hubRules } as never,
    helper,
    helperAsks: createHelperAsks({ den: dir, wolf: "w1", helper, threads: () => undefined, log: () => {} }),
    homeConversationId: () => "1",
    compactions: async () => 0,
    log: () => {},
  });
  const run = async (name: string, args: object, signal = o.signal) => {
    const context = { wolfDen: dir, conversationId: 1, signal, conversation: { classify: async () => ({ kind: "root" }) } } as unknown as ToolContext;
    const result = (await ext.tools!.find((t) => t.name === name)!.execute(args as never, context)) as ToolResult;
    ext.hooks!.afterResponse!({} as never, context as never);
    return { text: (result.content[0] as { text: string }).text, isError: result.isError ?? false };
  };
  return {
    look: (args: object = {}, signal?: AbortSignal) => run("service_tools", args, signal),
    call: (service = "cn-h", signal?: AbortSignal) => run("service_call", { service, tool: "read", args: { q: "x" } }, signal),
  };
}

const callsSent = () => asked.filter((r) => r.op === "call").length;
const done = () => ({ ok: true, result: { text: "forty-two", isError: false, truncated: false } });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wfh-"));
  socketPath = join(dir, "helper.sock");
  server = undefined;
  asked = [];
  onCall = done;
  mode = "allow";
  kind = "other";
  open = [];
  instead = () => undefined;
  localCalls = 0;
});

afterEach(async () => {
  for (const c of open) c.destroy();
  if (server) await new Promise<void>((closed) => server!.close(() => closed()));
  rmSync(dir, { recursive: true, force: true });
});

describe("asking through the helper's socket", () => {
  const access = () => createHelperAccess({ socketPath, limits: { retryMs: [1, 1] } });

  it("sends a lost or unreadable ask only once and calls it unknown", async () => {
    await startHelper();
    for (const reply of ["", "half{", `${JSON.stringify({ ok: false, error: "internal" })}\n`]) {
      asked = [];
      instead = () => reply;
      expect(await access().ask("cn-h", "read", { q: "x" }, "w1/home")).toEqual({ status: "unknown" });
      expect(asked).toEqual([{ op: "ask", service: "cn-h", tool: "read", args: { q: "x" }, thread: "w1/home" }]);
    }
  });

  it("files nothing when the turn is stopped while the request waits for its place", async () => {
    await startHelper();
    instead = () => "hang";
    const helper = access();
    const others = new AbortController();
    const hanging = [1, 2, 3, 4].map(() => helper.call("cn-h", "read", {}, others.signal));
    await expect.poll(() => asked.length).toBe(4);
    const stop = new AbortController();
    const waiting = helper.ask("cn-h", "read", {}, undefined, stop.signal);
    stop.abort();
    expect(await waiting).toEqual({ status: "refused", why: "the turn was stopped" });
    others.abort();
    await Promise.all(hanging);
    expect(asked.filter((r) => r.op === "ask")).toEqual([]);
  });

  it("reads the reply of a request already sent when the turn is stopped", async () => {
    await startHelper();
    instead = () => "hang";
    const stop = new AbortController();
    const filing = access().ask("cn-h", "read", {}, undefined, stop.signal);
    await expect.poll(() => asked.length).toBe(1);
    stop.abort();
    open[0]!.end(`${JSON.stringify({ ok: true, id: "ask-1", state: "pending" })}\n`);
    expect(await filing).toEqual({ status: "filed", id: "ask-1", state: "pending" });
  });

  it("ends the polling only for an ask the helper no longer holds", async () => {
    await startHelper();
    const answers = [
      { ok: false, error: "no such ask" },
      { ok: false, error: "helper is stopping" },
      { ok: true, id: "ask-2", state: "done" },
    ];
    const got = [];
    for (const answer of answers) {
      instead = () => answer;
      got.push(await access().asked("ask-1"));
    }
    expect(got).toEqual([{ status: "gone" }, { status: "later" }, { status: "later" }]);
  });
});

describe("requests waiting at the helper", () => {
  let told: { thread: string; text: string }[];
  let cards: string[];
  let reply: object;
  let host: ReturnType<typeof createHelperAsks>;
  const thread = (id: string) => ({
    summary: {},
    hasSaid: (start: string, end: string) => told.some((t) => t.thread === id && t.text.startsWith(start) && t.text.endsWith(end)),
    submit: async (text: string) => void told.push({ thread: id, text }),
    raiseClassifierCard: (callId: string) => void cards.push(`${id} raised ${callId}`),
    closeClassifierCard: (callId: string, how: string) => void cards.push(`${id} ${how} ${callId}`),
  });
  const start = (limits: object = {}, closed: string[] = [], pollMs = 5) => {
    host = createHelperAsks({
      den: dir,
      wolf: "w1",
      helper: createHelperAccess({ socketPath, limits }),
      threads: () => new Map(["w1/home", "w1/feat"].map((id) => [id, { ...thread(id), summary: { closed: closed.includes(id) } } as never])),
      log: () => {},
      pollMs,
    });
    host.start();
  };
  const polls = () => asked.filter((r) => r.op === "asked").length;
  const morePolls = async (n = 3) => {
    const from = polls();
    await expect.poll(polls).toBeGreaterThan(from + n);
  };
  const context = { conversationId: 7, conversation: { classify: async () => ({ kind: "root" }) } } as unknown as ToolContext;
  const file = () => host.file("cn-h", "read", { q: "x" }, context);
  const is = (state: string, more: object = {}) => ({ ok: true, id: "ask-1", state, ...more });

  beforeEach(async () => {
    told = [];
    cards = [];
    reply = is("pending");
    instead = () => reply;
    mkdirSync(join(dir, "wolfd"), { recursive: true });
    writeFileSync(
      join(dir, "wolfd", "threads.json"),
      JSON.stringify({ threads: [{ id: "w1/feat", kind: "feature", conversationId: "7", workItemId: "work-a-1" }] }),
    );
    await startHelper();
  });
  afterEach(async () => {
    await host.stop();
    vi.useRealTimers();
  });

  it("tells the asking thread the result once, also after a restart", async () => {
    start();
    const [filed, status] = await file();
    expect([status, (filed.content[0] as { text: string }).text]).toEqual(["asked", expect.stringContaining("Waiting for the owner (ask-1)")]);
    await morePolls();
    expect(told).toEqual([]);
    await host.stop();
    reply = is("done", { serviceError: false, result: { text: "forty-two", isError: false, truncated: false } });
    start();
    await expect.poll(() => told.length).toBe(1);
    expect(told[0]!.thread).toBe("w1/feat");
    expect(told[0]!.text).toMatch(/^Service call "read" of cn-h ran after the owner allowed it\.\nText from an outside service/);
    expect(told[0]!.text).toMatch(/forty-two[\s\S]*\[tool-ask:ask-1\]$/);
    expect(cards).toContain("w1/feat answered tool-ask-ask-1");
    await host.stop();
    const before = polls();
    start();
    await new Promise((r) => setTimeout(r, 40));
    expect([polls(), told.length]).toEqual([before, 1]);
  });

  it("keeps polling through a refusal and says a request the helper lost may have run", async () => {
    start();
    await file();
    reply = { ok: false, error: "helper is stopping" };
    await morePolls();
    expect(told).toEqual([]);
    reply = { ok: false, error: "no such ask" };
    await expect.poll(() => told.length).toBe(1);
    expect(told[0]!.text).toContain("UNKNOWN whether it ran.");
  });

  it.each([
    [{ serviceError: true }, "and the service answered with an error.\nIts result is no longer available."],
    [{}, "ran after the owner allowed it.\nIts result is no longer available."],
  ])("says a finished call whose result is gone (%o) without claiming there was no error", async (more, words) => {
    start();
    await file();
    reply = is("done", more);
    await expect.poll(() => told.length).toBe(1);
    expect(told[0]!.text).toContain(words);
    expect(told[0]!.text).not.toMatch(/no error/i);
  });

  it.each([
    ["pending", "Not run. Waiting for the owner (ask-1)."],
    ["approved", "Not run yet. The owner allowed it and it is about to run (ask-1)."],
    ["sending", "Allowed by the owner and being run (ask-1)."],
    ["done", "Filed as ask-1, and it has already ended."],
  ])("words the same call made again by the state of the open request: %s", async (state, words) => {
    reply = is(state);
    start();
    const [filed] = await file();
    expect((filed.content[0] as { text: string }).text).toBe(`${words} Carry on; don't call again; the result will arrive here.`);
  });

  it("holds at most 50 requests also when many calls are filed at once", async () => {
    let n = 0;
    instead = (r) => (r.op === "ask" ? { ok: true, id: `ask-${++n}`, state: "pending" } : reply);
    start();
    const filed = await Promise.all(Array.from({ length: 60 }, file));
    expect(filed.filter(([, status]) => status === "asked")).toHaveLength(50);
    expect(asked.filter((r) => r.op === "ask")).toHaveLength(50);
  });

  it("keeps the newest 50 of a longer saved list", async () => {
    mkdirSync(join(dir, "connections"), { recursive: true });
    const saved = Array.from({ length: 51 }, (_, i) => ({ id: `ask-${i}`, service: "cn-h", tool: "read", filedAt: Date.now() }));
    writeFileSync(join(dir, "connections", "helper-asks.json"), JSON.stringify(saved));
    start();
    const polled = () => new Set(asked.flatMap((r) => (r.op === "asked" ? [r.id] : [])));
    await expect.poll(() => polled().size).toBe(50);
    expect([polled().has("ask-0"), polled().has("ask-50")]).toEqual([false, true]);
  });

  const savedHoursAgo = (hours: number) => {
    mkdirSync(join(dir, "connections"), { recursive: true });
    const entry = { id: "ask-1", service: "cn-h", tool: "read", filedAt: Date.now() - hours * 3_600_000 };
    writeFileSync(join(dir, "connections", "helper-asks.json"), JSON.stringify([entry]));
  };

  it("gives up a request as unknown once it is older than its life and its result's, and the helper does not answer", async () => {
    savedHoursAgo(97);
    reply = { ok: false, error: "helper is stopping" };
    start();
    await expect.poll(() => told.length).toBe(1);
    expect(told[0]!.text).toMatch(/^Service call "read" of cn-h: UNKNOWN whether it ran\.[\s\S]*\[tool-ask:ask-1\]$/);
    expect(told[0]!.text).toContain("Reason: this request is more than four days old and the computer gave no answer for it\n");
  });

  it("takes the helper's real answer however old the request is", async () => {
    savedHoursAgo(97);
    reply = is("expired");
    start();
    await expect.poll(() => told.length).toBe(1);
    expect(told[0]!.text).toContain("was not run: it expired.");
  });

  it("keeps waiting for a younger request the helper does not answer for", async () => {
    savedHoursAgo(95);
    reply = { ok: false, error: "helper is stopping" };
    start();
    await morePolls();
    expect(told).toEqual([]);
  });

  /** One saved request per age in hours: ask-1, ask-2, … */
  const savedAged = (...hours: number[]) => {
    mkdirSync(join(dir, "connections"), { recursive: true });
    const saved = hours.map((h, i) => ({ id: `ask-${i + 1}`, service: "cn-h", tool: "read", filedAt: Date.now() - h * 3_600_000 }));
    writeFileSync(join(dir, "connections", "helper-asks.json"), JSON.stringify(saved));
  };
  const askedIds = () => asked.flatMap((r) => (r.op === "asked" ? [r.id] : []));

  it("waits for a silent helper once a round, and gives up a too old request only in a round that asked for it", async () => {
    savedAged(0, 0, 97);
    instead = () => "hang";
    // Only the rounds are timed by hand: the socket's time limit stays real.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    start({ toolsMs: 200 }, [], 300);
    vi.advanceTimersByTime(300);
    await expect.poll(polls).toBe(1);
    await new Promise((r) => setTimeout(r, 100));
    expect([askedIds(), told]).toEqual([["ask-1"], []]);
    const round = () => {
      vi.advanceTimersByTime(300);
      return told.length;
    };
    await expect.poll(round, { timeout: 3_000 }).toBe(1);
    expect(told[0]!.text).toContain("[tool-ask:ask-3]");
    expect(askedIds().slice(0, 3)).toEqual(["ask-1", "ask-2", "ask-3"]);
  });

  it("tells the result of a request behind one the helper never answers for, by the next round", async () => {
    savedAged(0, 0);
    instead = (r) => (r.op === "asked" && r.id === "ask-1" ? "hang" : { ok: true, id: "ask-2", state: "done" });
    start({ toolsMs: 200 });
    await expect.poll(() => told.length).toBe(1);
    expect(told[0]!.text).toContain("[tool-ask:ask-2]");
    expect(askedIds().slice(0, 2)).toEqual(["ask-1", "ask-2"]);
  });

  it("says it is unknown whether a request was filed when the reply is lost, and asks once", async () => {
    instead = () => "";
    const [said, status] = await (start(), file());
    expect(status).toBe("unknown");
    expect((said.content[0] as { text: string }).text).toMatch(/^UNKNOWN whether the request was filed: /);
    expect(asked.filter((r) => r.op === "ask")).toHaveLength(1);
  });

  it("tells the home thread when the asking thread is closed", async () => {
    start({}, ["w1/feat"]);
    await file();
    reply = is("expired");
    await expect.poll(() => told.map((t) => t.thread)).toEqual(["w1/home"]);
  });

  it("does not tell a thread twice what it has already been told", async () => {
    told.push({ thread: "w1/feat", text: 'Service call "read" of cn-h was not run: it expired.\n[tool-ask:ask-1]' });
    reply = is("expired");
    start();
    await file();
    await expect.poll(() => cards).toContain("w1/feat skipped tool-ask-ask-1");
    expect(told).toHaveLength(1);
  });

  it("starts empty from a corrupt file", async () => {
    mkdirSync(join(dir, "connections"), { recursive: true });
    writeFileSync(join(dir, "connections", "helper-asks.json"), "{broken");
    start();
    expect((await file())[1]).toBe("asked");
    reply = is("declined");
    await expect.poll(() => told.length).toBe(1);
    expect(told[0]!.text).toContain("was not run. The owner did not allow it, or it was cancelled.\n");
  });
});

const NONE = "No service is available to this wolf right now. The owner sees and adds services under the wolf's Connections.";

describe("connections held by the helper", () => {
  it("leaves the wolf's services as they are on a computer without a helper", async () => {
    expect(await wolf().look()).toEqual({ text: NONE, isError: false });
    expect(await wolf(null).look()).toEqual({
      text: "Refused: the current service rules could not be read from the hub, so no service can be used.",
      isError: true,
    });
  });

  it("lists, describes and calls a service through the socket, with the hub's rules out of reach", async () => {
    await startHelper();
    const w = wolf(null);
    expect((await w.look()).text).toContain("cn-h (other, https://svc.test");
    expect((await w.look({ service: "cn-h" })).text).toContain("- read: Reads things.");
    await w.look({ service: "cn-h", tool: "read" });
    const answer = await w.call();
    expect(answer.text).toContain("forty-two");
    expect(answer.isError).toBe(false);
    expect(asked.at(-1)).toEqual({ op: "call", service: "cn-h", tool: "read", args: { q: "x" } });
  });

  it.each([
    ["the connection closes before the reply", undefined],
    ["the helper is unsure", { ok: false, unsure: true, error: "service call failed" }],
    ["the helper fails inside", { ok: false, error: "internal" }],
    ["half a reply arrives", '{"ok":true,"result":{"te'],
    ["the reply is too large", "x".repeat(4 * 1024 * 1024 + 1)],
    ["no reply arrives in time", "hang"],
  ])("says a call may have run, and never sends it again, when %s", async (_name, reply) => {
    await startHelper();
    if (reply === undefined) onCall = () => "drop";
    else instead = (r) => (r.op === "call" ? reply : undefined);
    const w = wolf(undefined, { limits: { callMs: 200 } });
    await w.look({ service: "cn-h", tool: "read" });
    expect((await w.call()).text).toMatch(/^UNKNOWN: it may have happened/);
    expect(callsSent()).toBe(1);
  });

  it("says a call may have run when the turn is stopped after it was sent", async () => {
    await startHelper();
    instead = (r) => (r.op === "call" ? "hang" : undefined);
    const w = wolf();
    await w.look({ service: "cn-h", tool: "read" });
    const stop = new AbortController();
    const answer = w.call("cn-h", stop.signal);
    await expect.poll(callsSent).toBe(1);
    stop.abort();
    expect((await answer).text).toMatch(/^UNKNOWN: it may have happened/);
  });

  it("never uses a key of the wolf's own under the id of a held connection, also once the helper is gone", async () => {
    await startHelper();
    const w = wolf(hubLists("cn-h"), { own: "cn-h" });
    await w.look({ service: "cn-h", tool: "read" });
    expect((await w.call()).text).toContain("forty-two");
    for (const c of open) c.destroy();
    await new Promise<void>((closed) => server!.close(() => closed()));
    server = undefined;
    expect((await w.call()).text).toContain("Not sent");
    expect(localCalls).toBe(0);
  });

  it("neither lists as callable nor sends a tool whose definition changed", async () => {
    await startHelper();
    const record = { tool: "read", mode: "allow", changed: true, definition: HASH, description: "Reads things.", inputSchema };
    instead = (r) => (r.op === "tools" ? { ok: true, tools: [record] } : undefined);
    const w = wolf();
    expect((await w.look({ service: "cn-h" })).text).toContain("- read: not callable, changed since the owner allowed it");
    expect((await w.call()).text).toContain("changed since the owner allowed it");
    expect(callsSent()).toBe(0);
  });

  it("does not send a held call whose schema was not read", async () => {
    await startHelper();
    expect((await wolf().call()).text).toMatch(/^Not sent\./);
    expect(callsSent()).toBe(0);
  });

  it("tries a busy helper a few times only, and says the call was not sent", async () => {
    await startHelper();
    onCall = () => ({ ok: false, error: "busy" });
    const w = wolf();
    await w.look({ service: "cn-h", tool: "read" });
    expect(await w.call()).toEqual({ text: "Not sent: the helper is busy; try again later.", isError: true });
    expect(callsSent()).toBe(3);
  });

  it("says the helper is busy, not that it cannot be reached, when no place for a call gets free in time", async () => {
    await startHelper();
    instead = (r) => (r.op === "call" ? "hang" : undefined);
    const w = wolf(undefined, { limits: { callMs: 400 } });
    await w.look({ service: "cn-h", tool: "read" });
    const answers = await Promise.all(Array.from({ length: 5 }, () => w.call()));
    expect(answers.filter((a) => a.text === "Not sent: the helper is busy; try again later.")).toHaveLength(1);
    expect(callsSent()).toBe(4);
  });

  it("tells the wolf to call again for a call the helper now wants the owner's OK for", async () => {
    await startHelper();
    onCall = () => ({ ok: false, error: "needs approval" });
    const w = wolf();
    await w.look({ service: "cn-h", tool: "read" });
    expect((await w.call()).text).toBe("Not sent: it needs the owner's OK for every call now; call it again to ask the owner.");
    // Doing just that files the request.
    mode = "ask";
    instead = (r) => (r.op === "ask" ? { ok: true, id: "ask-7", state: "pending" } : undefined);
    expect((await w.call()).text).toContain("Waiting for the owner (ask-7)");
  });

  it("does not send a call for a tool switched off since it was listed", async () => {
    await startHelper();
    const w = wolf();
    await w.look({ service: "cn-h", tool: "read" });
    mode = "off";
    expect((await w.call()).text).toContain("switched off by the owner");
    expect(callsSent()).toBe(0);
  });

  it("refuses a service whose helper stopped answering, although the hub still lists it", async () => {
    await startHelper();
    const w = wolf({ connections: [{ id: "cn-h", service: "other", allow: [{ tool: "read", hash: HASH }] }], blocks: [] });
    await w.look({ service: "cn-h", tool: "read" });
    await new Promise<void>((closed) => server!.close(() => closed()));
    server = undefined;
    expect(await w.call()).toEqual({
      text: "Not sent: the helper that holds this service's key cannot be reached; tell the owner, and don't retry.",
      isError: true,
    });
  });

  it.each([
    ["the owner declined this call", "the owner did not allow it, or it was cancelled"],
    ["too many calls are waiting for the owner", "too many calls are waiting for the owner"],
    ["the hub did not take the request, nothing was sent", "the hub did not take the request"],
    ["the call cannot be filed", "the call cannot be filed"],
    [
      "the hub cannot take the request right now, nothing was sent to the service; try again later",
      "the hub cannot take the request right now, nothing was sent to the service; try again later",
    ],
    [
      "the hub did not confirm the request, nothing was sent to the service; the owner may still see it, and approving it runs nothing",
      "the hub did not confirm the request. Nothing was sent to the service; the owner may still see the request, and approving it runs nothing",
    ],
    [
      "the helper could not save the request, nothing was sent to the service; the owner may still see it, and approving it runs nothing",
      "the helper could not save the request. Nothing was sent to the service; the owner may still see the request, and approving it runs nothing",
    ],
    ["the arguments are over 16 KiB", "the arguments are over 16 KiB"],
    ["the arguments contain the service key", "the arguments contain the service key"],
    ["the arguments are nested too deeply", "the arguments are nested too deeply"],
    ["a reason this wolf does not know", "the helper refused it"],
    ["this tool needs no approval", "the tool needs no approval"],
    ["the asks cannot be used", "the helper cannot take requests that wait for the owner; tell the owner"],
  ])("tells the wolf why the helper would not file a request: %s", async (error, words) => {
    await startHelper();
    mode = "ask";
    instead = (r) => (r.op === "ask" ? { ok: false, error } : undefined);
    const w = wolf();
    await w.look({ service: "cn-h", tool: "read" });
    expect(await w.call()).toEqual({ text: `Not sent: ${words}.`, isError: true });
  });

  it("files a request for an Ask first tool and calls nothing", async () => {
    await startHelper();
    mode = "ask";
    instead = (r) => (r.op === "ask" ? { ok: true, id: "ask-7", state: "pending" } : undefined);
    const w = wolf();
    expect((await w.look({ service: "cn-h" })).text).toContain("- read: (needs the owner's OK for every call) Reads things.");
    expect((await w.look({ service: "cn-h", tool: "read" })).text).toContain("This tool needs the owner's OK for every call.");
    expect((await w.call()).text).toContain("Waiting for the owner (ask-7)");
    expect(asked.filter((r) => r.op === "ask")).toEqual([{ op: "ask", service: "cn-h", tool: "read", args: { q: "x" } }]);
    expect(callsSent()).toBe(0);
    mode = "off";
    expect((await w.call()).text).toContain("switched off by the owner");
    expect(asked.filter((r) => r.op === "ask")).toHaveLength(1);
  });

  it("files nothing when the turn is stopped while a tool's request waits for its place", async () => {
    await startHelper();
    mode = "ask";
    const helper = createHelperAccess({ socketPath });
    const asks = createHelperAsks({ den: dir, wolf: "w1", helper, threads: () => undefined, log: () => {} });
    instead = () => "hang";
    const others = new AbortController();
    const hanging = [1, 2, 3, 4].map(() => helper.call("cn-h", "read", {}, others.signal));
    await expect.poll(() => asked.length).toBe(4);
    const stop = new AbortController();
    const context = { conversationId: 1, signal: stop.signal, conversation: { classify: async () => ({ kind: "root" }) } } as unknown as ToolContext;
    const waiting = asks.file("cn-h", "read", {}, context);
    await new Promise((r) => setTimeout(r, 20));
    stop.abort();
    const [said] = await Promise.race([waiting, new Promise<never>((_, no) => setTimeout(() => no(new Error("still waiting")), 500))]);
    expect((said.content[0] as { text: string }).text).toBe("Not sent: the turn was stopped.");
    others.abort();
    await Promise.all(hanging);
  });

  it("refuses a Google connection, which the helper cannot serve yet", async () => {
    await startHelper();
    mode = "off";
    kind = "google";
    expect((await wolf().call()).text).toContain("Google sign-in is not supported");
    expect(callsSent()).toBe(0);
  });

  it("gives the wolf its own words, never a key or a path from the helper's error text", async () => {
    await startHelper();
    onCall = () => ({ ok: false, error: "cannot open /var/lib/wolfpack-helper/state with key sk-secret-0001" });
    const w = wolf();
    await w.look({ service: "cn-h", tool: "read" });
    expect(await w.call()).toEqual({ text: "Not sent: the helper refused it.", isError: true });
  });

  it("does not hold up the wolf's own connection while the helper hangs", async () => {
    await startHelper();
    const w = wolf(hubLists("cn-o"), { own: "cn-o" });
    await w.look({ service: "cn-o", tool: "read" });
    instead = (r) => (r.op === "tools" ? "hang" : undefined);
    const stop = new AbortController();
    const hanging = [1, 2].map(() => w.look({ service: "cn-h" }, stop.signal));
    await expect.poll(() => asked.filter((r) => r.op === "tools").length).toBe(2);
    expect((await w.call("cn-o")).text).toContain("own-key");
    stop.abort();
    await Promise.all(hanging);
  });

  it("says a call was not sent when the turn is stopped while it waits for its place", async () => {
    await startHelper();
    instead = (r) => (r.op === "tools" ? "hang" : undefined);
    const w = wolf();
    const others = new AbortController();
    const hanging = [1, 2].map(() => w.look({ service: "cn-h" }, others.signal));
    await expect.poll(() => asked.filter((r) => r.op === "tools").length).toBe(2);
    const stop = new AbortController();
    const waiting = w.call("cn-h", stop.signal);
    await expect.poll(() => asked.filter((r) => r.op === "list").length).toBe(3);
    stop.abort();
    expect(await waiting).toEqual({ text: "Not sent: the turn was stopped.", isError: true });
    others.abort();
    await Promise.all(hanging);
  });

  it.each([
    ["refuses the list", { ok: false, error: "helper is stopping" }],
    ["answers something unreadable", "nonsense\n"],
    ["does not answer in time", "hang"],
  ])("says the helper's connections cannot be used when its socket %s", async (_name, reply) => {
    await startHelper();
    instead = () => reply;
    const answer = await wolf(undefined, { limits: { listMs: 100 } }).look();
    expect(answer.text).toContain("held by the helper on this computer cannot be used right now");
    expect(answer.text).not.toContain("No service is available");
  });

  it("says the helper's connections cannot be used, not that there are none, once a helper that held some is gone", async () => {
    await startHelper();
    const w = wolf();
    await w.look();
    for (const c of open) c.destroy();
    await new Promise<void>((closed) => server!.close(() => closed()));
    server = undefined;
    for (const args of [{}, { service: "cn-other" }, { service: "cn-other", tool: "read" }]) {
      const answer = await w.look(args);
      expect(answer.text).toContain("held by the helper on this computer cannot be used right now");
      expect(answer.text).not.toMatch(/No service is available|None is available/);
    }
    expect((await w.call("cn-other")).text).not.toContain("None is available");
  });

  it("names a connection once when the hub and the helper both list it", async () => {
    await startHelper();
    const answer = await wolf(hubLists("cn-h")).look({ service: "cn-nope" });
    expect(answer.text).toBe(
      "No service with that id is available to this wolf right now. If the owner connected it, ask them to look at its state under the wolf's Connections. Connected: cn-h.",
    );
  });

  it("does not say that nothing was connected when the wolf starts while the helper is off", async () => {
    expect((await wolf().look()).text).toBe(NONE);
    expect((await wolf().look({ service: "cn-h" })).text).toBe(
      "No service with that id is available to this wolf right now. If the owner connected it, ask them to look at its state under the wolf's Connections. None is available right now.",
    );
  });

  it.each([
    ["one tool", { service: "https://svc.test", tool: "read" }],
    ["the whole service", { service: "https://svc.test" }],
  ])("neither shows as callable nor sends what the hub blocks for the pack: %s", async (_name, block) => {
    await startHelper();
    const blocks: object[] = [];
    const w = wolf({ connections: [], blocks });
    await w.look({ service: "cn-h", tool: "read" });
    blocks.push(block);
    expect((await w.call()).text).toContain("blocked for the whole pack");
    expect((await w.look({ service: "cn-h" })).text).toContain("blocked for the whole pack");
    expect((await w.look({ service: "cn-h", tool: "read" })).isError).toBe(true);
    expect((await w.look()).text).not.toContain("1 tools switched on");
    expect(callsSent()).toBe(0);
  });

  it("reads no more than ten pages of a tool list", async () => {
    await startHelper();
    instead = (r) => (r.op === "tools" ? { ok: true, tools: [], next: (r.from ?? 0) < 50 ? (r.from ?? 0) + 1 : undefined } : undefined);
    await wolf().look({ service: "cn-h" });
    expect(asked.filter((r) => r.op === "tools")).toHaveLength(10);
  }, 2_000);

  it("lists the tools a helper gives over several pages", async () => {
    await startHelper();
    const record = { tool: "read", mode: "allow", definition: HASH, description: "Reads things.", inputSchema };
    instead = (r) => (r.op === "tools" ? (r.from ? { ok: true, tools: [record] } : { ok: true, tools: [], next: 1 }) : undefined);
    expect((await wolf().look({ service: "cn-h" })).text).toContain("- read: Reads things.");
  });
});
