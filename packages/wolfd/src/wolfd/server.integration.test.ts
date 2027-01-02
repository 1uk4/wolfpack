/** Serving behaviours beyond the contract: snapshots on engine resync, mid-run attach, message reconstruction. */
import { mkdtempSync, rmSync } from "node:fs";
import { request as nodeRequest, type RequestOptions } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseThreadEvent, type ThreadEvent } from "@wolfpack/protocol";
import { applyEntry, messagesFromEntries } from "./threads/messages.js";
import { ScriptedEngine } from "./testing/scripted-engine.js";
import { WolfServer } from "./server.js";
import { CARD_DETAILS_KEY } from "@wolfpack/engine/turn";

const THREAD = `/v1/threads/${encodeURIComponent("w/home")}`;
const SUBMIT = `${THREAD}/submit`;
const STREAM = `${THREAD}/stream`;
const servers: WolfServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function boot(engine: ScriptedEngine): Promise<{ url: string; server: WolfServer }> {
  const server = new WolfServer({ name: "w", conversation: engine });
  servers.push(server);
  await server.attach();
  return { url: await server.listen(), server };
}

async function readEvents(url: string, path: string, stopAfter?: number): Promise<ThreadEvent[]> {
  const res = await fetch(url + path);
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  const out: ThreadEvent[] = [];
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const data = buf
        .slice(0, i)
        .split("\n")
        .find((l) => l.startsWith("data: "))!
        .slice(6);
      buf = buf.slice(i + 2);
      if (data === "[DONE]") return out;
      const p = parseThreadEvent(JSON.parse(data));
      if (p.kind === "event") out.push(p.event);
      if (stopAfter && out.length >= stopAfter) {
        await reader.cancel();
        return out;
      }
    }
  }
  return out;
}

const post = (url: string, path: string, body: unknown) =>
  fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

describe("WolfServer", () => {
  it("reports wolf status busy while a turn runs, online after; one merged assistant message per turn", async () => {
    const { url } = await boot(new ScriptedEngine({ delayMs: 20 }));
    const status = async () => ((await (await fetch(`${url}/v1/wolves`)).json()) as any).wolves[0].status;
    expect(await status()).toBe("online");
    await post(url, SUBMIT, { input: "hi", whenBusy: "reject" });
    expect(await status()).toBe("busy");
    await readEvents(url, STREAM);
    expect(await status()).toBe("online");
    const t: any = await (await fetch(`${url}${THREAD}`)).json();
    expect(t.messages.map((m: any) => m.role)).toEqual(["user", "assistant"]);
    expect(t.messages[1].text).toBe("Let me take a look at that file.\n\nIt describes a pack of durable agents.");
  });

  it("an engine snapshot mid-stream becomes a protocol snapshot for live subscribers", async () => {
    const engine = new ScriptedEngine({ delayMs: 25 });
    const { url } = await boot(engine);
    await post(url, SUBMIT, { input: "hi", whenBusy: "reject" });
    const pending = readEvents(url, STREAM);
    await new Promise((r) => setTimeout(r, 80));
    engine.forceSnapshot();
    const events = await pending;
    const snap = events.find((e) => e.type === "snapshot");
    expect(snap).toBeDefined();
    expect(events.at(-1)?.type).toBe("turn-end");
  });

  it("a diverged message_end reaches subscribers as a protocol snapshot carrying the final text", async () => {
    const engine = new ScriptedEngine({ delayMs: 20, script: [{ kind: "text", text: "abandoned partial" }] });
    engine.divergeNextFinal("the real answer");
    const { url } = await boot(engine);
    await post(url, SUBMIT, { input: "hi", whenBusy: "reject" });
    const events = await readEvents(url, STREAM);
    const snaps = events.filter((e) => e.type === "snapshot") as any[];
    expect(snaps).toHaveLength(1);
    expect(snaps[0].thread.messages.at(-1).text).toBe("the real answer");
    expect(snaps[0].inFlight.text).toBe("the real answer");
    expect(events.at(-1)?.type).toBe("turn-end");
    const text = events
      .filter((e) => e.type === "text-delta")
      .map((e: any) => e.text)
      .join("");
    expect(text).toBe("abandoned partial"); // live deltas are not retracted; the snapshot is the reset
  });

  it("a restreamed head and an unstreamed tail both reach a live subscriber", async () => {
    const engine = new ScriptedEngine({ delayMs: 20, script: [{ kind: "text", text: "MIDDLE-" }] });
    engine.restreamNext("HEAD-", "TAIL");
    const { url } = await boot(engine);
    await post(url, SUBMIT, { input: "hi", whenBusy: "reject" });
    const events = await readEvents(url, STREAM);
    const text = events
      .filter((e) => e.type === "text-delta")
      .map((e: any) => e.text)
      .join("");
    expect(text).toBe("HEAD-MIDDLE-TAIL");
    expect(events.some((e) => e.type === "snapshot")).toBe(false);
  });

  it("attaching mid-run presents the in-flight turn", async () => {
    const engine = new ScriptedEngine({ delayMs: 30 });
    await engine.submit({ input: "early", whenBusy: "reject" });
    await new Promise((r) => setTimeout(r, 140)); // some text has streamed
    const { url } = await boot(engine);
    const t: any = await (await fetch(`${url}${THREAD}`)).json();
    expect(t.busy).toBe(true);
    const events = await readEvents(url, STREAM);
    expect(events[0].type).toBe("turn-start");
    expect(events.at(-1)).toMatchObject({ type: "turn-end", reason: "complete" });
  });
});

const entry = (id: number, kind: string, message: unknown): any => ({ id, kind, model: [message] });

describe("live tool results", () => {
  it("attaches results through the live event path (tool_execution_end), not a snapshot", async () => {
    const engine = new ScriptedEngine({
      delayMs: 1,
      script: [
        { kind: "tool", name: "bash", args: { command: "ls" }, updates: [], result: "out" },
        { kind: "text", text: "done" },
      ],
    });
    const { url } = await boot(engine);
    await post(url, SUBMIT, { input: "go", whenBusy: "reject" });
    await readEvents(url, STREAM);
    const t: any = await (await fetch(`${url}${THREAD}`)).json();
    const a = t.messages.find((m: any) => m.role === "assistant");
    expect(a.text).toBe("done");
    expect(a.tools).toHaveLength(1);
    expect(a.tools[0]).toMatchObject({ name: "bash", args: { command: "ls" }, result: "out", isError: false });
  });
});

describe("object seq", () => {
  const cl = (id: string, objectId: string) => ({
    type: "toolCall",
    id,
    name: "show_checklist",
    arguments: { objectId, items: [{ id: "a", label: "A", state: "todo" }] },
  });
  const assistant = (id: number, ts: number, ...calls: any[]) => entry(id, "pi.assistant", { role: "assistant", timestamp: ts, content: calls });
  const result = (id: number, callId: string, isError = false) =>
    entry(id, "pi.tool_result", { role: "toolResult", toolCallId: callId, isError, content: [{ type: "text", text: "ok" }] });
  const objects = (list: any[]) => list.flatMap((m) => m.objects ?? []).map((o: any) => [o.objectId, o.rev, o.seq]);

  it("a failed (isError) call bumps neither seq nor rev", () => {
    const list: any[] = [];
    for (const e of [assistant(1, 100, cl("a", "A")), result(2, "a"), assistant(3, 200, cl("b", "A")), result(4, "b", true)]) applyEntry(list, e);
    expect(objects(list)).toEqual([["A", 1, 1]]);
  });

  it("a replayed result is not double-counted", () => {
    const list: any[] = [];
    for (const e of [assistant(1, 100, cl("a", "A")), result(2, "a"), result(3, "a")]) applyEntry(list, e);
    expect(objects(list)).toEqual([["A", 1, 1]]);
  });
});

describe("a user message and a hand-off card", () => {
  const raise = (id: number, callId: string, tool: string) => [
    entry(id, "pi.assistant", { role: "assistant", timestamp: id * 100, content: [{ type: "toolCall", id: callId, name: tool, arguments: {} }] }),
    entry(id + 1, "pi.tool_result", {
      role: "toolResult",
      toolCallId: callId,
      toolName: tool,
      content: [],
      timestamp: id * 100 + 1,
      details: { [CARD_DETAILS_KEY]: { tool, fields: [{ id: "confirm", kind: "confirm", label: "Hand off?" }] } },
    }),
  ];

  it("supersedes a pending ask but leaves a pending thread_open call open", () => {
    const list: any[] = [];
    for (const e of [...raise(1, "ask1", "ask"), ...raise(3, "h1", "thread_open"), entry(5, "pi.user", { role: "user", timestamp: 900, content: "hi" })])
      applyEntry(list, e);
    const calls = list.flatMap((m) => m.tools ?? []);
    expect(calls.map((c: any) => [c.callId, c.closed ?? null])).toEqual([
      ["ask1", "superseded"],
      ["h1", null],
    ]);
  });
});

describe("tool call dedup by callId", () => {
  const call = (id: string, command = "ls") => ({ type: "toolCall", id, name: "bash", arguments: { command } });
  const assistant = (id: number, ts: number, ...calls: any[]) => entry(id, "pi.assistant", { role: "assistant", timestamp: ts, content: calls });
  const result = (id: number, callId: string, text = "out") =>
    entry(id, "pi.tool_result", { role: "toolResult", toolCallId: callId, content: [{ type: "text", text }] });

  it("one tools entry per callId when the SAME round is delivered again under a different entry id", () => {
    const list: any[] = [];
    for (const e of [
      assistant(3, 100, call("a"), call("b")),
      result(4, "a"),
      result(5, "b"),
      assistant(9, 100, call("a"), call("b")),
      result(10, "a"),
      result(11, "b"),
    ])
      applyEntry(list, e);
    expect(list).toHaveLength(1);
    expect(list[0].tools.map((t: any) => t.callId)).toEqual(["a", "b"]);
    expect(list[0].tools.every((t: any) => t.result === "out")).toBe(true);
  });

  it("a replayed round with a new call in it keeps the new call", () => {
    const list: any[] = [];
    applyEntry(list, assistant(1, 100, call("a")));
    applyEntry(list, assistant(4, 100, call("a"), call("c")));
    expect(list[0].tools.map((t: any) => t.callId)).toEqual(["a", "c"]);
  });

  it("a reused id (DeepSeek call_0) keeps every call, each paired with its own result: across turns and rounds", () => {
    const list: any[] = [];
    for (const e of [
      entry(1, "pi.user", { role: "user", content: "one", timestamp: 1 }),
      assistant(2, 100, call("call_0", "git status")),
      result(3, "call_0", "first"),
      entry(4, "pi.user", { role: "user", content: "two", timestamp: 2 }),
      assistant(5, 200, call("call_0", "git status")),
      result(6, "call_0", "second"),
      assistant(7, 300, call("call_0", "git status")),
      result(8, "call_0", "third"),
    ])
      applyEntry(list, e);
    const calls = list.flatMap((m) => m.tools ?? []);
    expect(calls.map((t: any) => t.result)).toEqual(["first", "second", "third"]);
  });
});

describe("messagesFromEntries", () => {
  it("keeps oversized args an object, truncating largest-first, surrogate-safe", () => {
    const huge = "😀".repeat(3000);
    const msgs = messagesFromEntries([
      entry(1, "pi.assistant", {
        role: "assistant",
        content: [{ type: "toolCall", id: "c", name: "write", arguments: { path: "a.ts", content: huge, nested: { x: huge }, n: 1 } }],
      }),
    ]);
    const args: any = msgs[0].tools![0].args;
    expect(typeof args).toBe("object");
    expect(args._truncated).toBe(true);
    expect(args.path).toBe("a.ts");
    expect(args.n).toBe(1);
    expect(JSON.stringify(args).length).toBeLessThanOrEqual(4200);
    expect(args.content).not.toMatch(/[\ud800-\udbff]…$/);
  });
  it("terminates on an ask-shaped call with hundreds of short strings, returning a truncated object", { timeout: 2000 }, () => {
    const choices = (q: number) =>
      [0, 1, 2].map((c) => ({ label: `choice label number ${q}-${c}`, value: `choice value number ${q}-${c}`, tradeoff: `choice tradeoff text ${q}-${c}` }));
    const questions = Array.from({ length: 20 }, (_, q) => ({ id: `question-id-${q}`, ask: `question text number ${q}`, choices: choices(q) }));
    const msgs = messagesFromEntries([
      entry(1, "pi.assistant", {
        role: "assistant",
        content: [{ type: "toolCall", id: "c", name: "ask", arguments: { pages: [{ title: "a page title here", questions }] } }],
      }),
    ]);
    const args: any = msgs[0].tools![0].args;
    expect(typeof args).toBe("object");
    expect(args._truncated).toBe(true);
    expect(args.pages[0].questions[19].choices[2].tradeoff.length).toBe(17);
  });
  it("leaves 17-character strings alone, even when the total stays over the cap", { timeout: 2000 }, () => {
    const lone = messagesFromEntries([
      entry(1, "pi.assistant", { role: "assistant", content: [{ type: "toolCall", id: "c", name: "r", arguments: { s: "x".repeat(17) } }] }),
    ]);
    expect(lone[0].tools![0].args).toEqual({ s: "x".repeat(17) });
    const many = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`k${i}`, "y".repeat(17)]));
    const msgs = messagesFromEntries([entry(2, "pi.assistant", { role: "assistant", content: [{ type: "toolCall", id: "d", name: "r", arguments: many }] })]);
    expect(msgs[0].tools![0].args).toEqual(many);
  });
  it("small args carry no _truncated", () => {
    const msgs = messagesFromEntries([
      entry(1, "pi.assistant", { role: "assistant", content: [{ type: "toolCall", id: "c", name: "r", arguments: { path: "a" } }] }),
    ]);
    expect(msgs[0].tools![0].args).toEqual({ path: "a" });
  });
  const entry = (id: number, kind: string, message: unknown): any => ({ id, kind, model: [message] });
  it("keeps user + assistant text, merges rounds, tool-only rounds carry tools only", () => {
    const msgs = messagesFromEntries([
      entry(1, "pi.user", { role: "user", content: "q", timestamp: 1000 }),
      entry(2, "pi.system", { role: "system", content: "" }),
      entry(3, "pi.assistant", { role: "assistant", content: [{ type: "toolCall", id: "c", name: "read" }] }),
      entry(4, "pi.tool_result", { role: "toolResult", content: [{ type: "text", text: "r" }] }),
      entry(5, "pi.assistant", { role: "assistant", content: [{ type: "text", text: "a" }] }),
      entry(6, "pi.assistant", {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "t" },
          { type: "text", text: "b" },
        ],
      }),
    ]);
    expect(msgs).toEqual([
      { id: "entry-1", role: "user", text: "q", at: new Date(1000).toISOString() },
      {
        id: "entry-3",
        role: "assistant",
        text: "a\n\nb",
        at: expect.any(String),
        tools: [{ callId: "c", name: "read", args: {}, textOffset: 0 }],
      },
    ]);
  });
  it("pairs results, offsets calls into merged text, caps args and results", () => {
    const big = "x".repeat(5000);
    const msgs = messagesFromEntries([
      entry(1, "pi.user", { role: "user", content: "q", timestamp: 1000 }),
      entry(2, "pi.assistant", {
        role: "assistant",
        content: [
          { type: "text", text: "hi" },
          { type: "toolCall", id: "c1", name: "bash", arguments: { command: big } },
        ],
      }),
      entry(3, "pi.tool_result", { role: "toolResult", toolCallId: "c1", isError: true, content: [{ type: "text", text: big }] }),
      entry(4, "pi.assistant", { role: "assistant", content: [{ type: "toolCall", id: "c2", name: "read", arguments: { path: "a" } }] }),
      entry(5, "pi.tool_result", { role: "toolResult", toolCallId: "c2", isError: false, content: [{ type: "text", text: "ok" }] }),
      entry(6, "pi.assistant", { role: "assistant", content: [{ type: "text", text: "done" }] }),
    ]);
    expect(msgs).toHaveLength(2);
    const a = msgs[1];
    expect(a.text).toBe("hi\n\ndone");
    expect(a.tools).toHaveLength(2);
    expect(a.tools![0]).toMatchObject({ callId: "c1", name: "bash", textOffset: 2, isError: true, resultTruncated: true });
    expect(a.tools![0].result).toHaveLength(4096);
    expect(JSON.stringify(a.tools![0].args).length).toBeLessThan(1200);
    expect(a.tools![1]).toMatchObject({ callId: "c2", result: "ok", isError: false, textOffset: 2 });
    expect(a.tools![1].resultTruncated).toBeUndefined();
  });
});

describe("workspace branch tree route", () => {
  it("404s for a workspace id other than the one this wolf serves", async () => {
    const server = new WolfServer({ name: "w", conversation: new ScriptedEngine(), workspace: process.cwd(), workspaceId: "mine" });
    servers.push(server);
    await server.attach();
    const url = await server.listen();
    const res = await fetch(url + "/v1/workspaces/other/branches");
    expect(res.status).toBe(404);
    const own = await fetch(url + "/v1/workspaces/mine/branches");
    expect(own.status).toBe(200);
  });

  it("builds a feature branch's workId from the wolf's single domain, and omits it when the domain is not exactly one", async () => {
    const { execFileSync } = await import("node:child_process");
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "ws-branches-"));
    const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, stdio: "ignore" });
    git("init", "-b", "main");
    writeFileSync(join(dir, "f"), "x");
    git("add", "f");
    git("commit", "-m", "init");
    git("branch", "feat/aBcDeFg-thing");
    const workIds = async (domains?: string[]) => {
      const server = new WolfServer({ name: "w", conversation: new ScriptedEngine(), workspace: dir, workspaceId: "my-ws", ...(domains ? { domains } : {}) });
      servers.push(server);
      await server.attach();
      const url = await server.listen();
      const body = (await (await fetch(url + "/v1/workspaces/my-ws/branches")).json()) as { branches: { name: string; workId?: string }[] };
      return body.branches.find((b) => b.name === "feat/aBcDeFg-thing")?.workId;
    };
    expect(await workIds(["acme-app"])).toBe("work-acme-app-aBcDeFg");
    expect(await workIds(["a", "b"])).toBeUndefined();
    expect(await workIds()).toBeUndefined();
  });
});

/** The status of one request with exactly these headers (over TCP or a unix socket); a stream is cut after its head. */
function status(to: string, path: string, headers: Record<string, string> = {}, method = "GET"): Promise<number> {
  const u = to.startsWith("unix:") ? undefined : new URL(to);
  const target: RequestOptions = u ? { host: u.hostname, port: u.port } : { socketPath: to.slice("unix:".length) };
  return new Promise((resolve, reject) => {
    const r = nodeRequest({ ...target, path, method, headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
      if (String(res.headers["content-type"]).startsWith("text/event-stream")) r.destroy();
    });
    r.on("error", reject);
    r.end();
  });
}

describe("WolfServer local requests: Host and Origin", () => {
  it("over TCP refuses a foreign Host, and a foreign or null Origin for a read, a bodyless POST and a stream", async () => {
    const { url } = await boot(new ScriptedEngine());
    for (const path of ["/v1/wolves", "/healthz"]) expect(await status(url, path, { Host: "other.example" })).toBe(403);
    expect(await status(url, "/v1/wolves", { Host: "wolf" })).toBe(403);
    for (const Origin of ["https://other.example", "null"]) {
      expect(await status(url, "/v1/wolves", { Origin })).toBe(403);
      expect(await status(url, `${THREAD}/abort`, { Origin }, "POST")).toBe(403);
      expect(await status(url, STREAM, { Origin })).toBe(403);
    }
    // workerd and the CLI send no Origin; a console page behind a local proxy keeps its own, and the browser says same-origin.
    expect(await status(url, "/v1/wolves")).toBe(200);
    expect(await status(url, "/v1/wolves", { Origin: new URL(url).origin })).toBe(200);
    const Origin = "http://127.0.0.1:3210";
    expect(await status(url, "/v1/wolves", { Origin })).toBe(403);
    expect(await status(url, "/v1/wolves", { Origin, "Sec-Fetch-Site": "same-origin" })).toBe(200);
  });

  it("over a unix socket needs no Host name (Node sends `localhost` there) but still refuses a foreign Origin", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wsock-"));
    const server = new WolfServer({ name: "w", conversation: new ScriptedEngine() });
    servers.push(server);
    await server.attach();
    const sock = await server.listenSocket(join(dir, "s", "serve.sock"));
    try {
      expect(await status(sock, "/v1/wolves", { Host: "localhost" })).toBe(200);
      expect(await status(sock, "/v1/wolves", { Host: "any.name" })).toBe(200);
      expect(await status(sock, "/v1/wolves", { Origin: "https://other.example" })).toBe(403);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
