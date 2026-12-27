/**
 * Wolf-to-wolf messages on the hub (work-wolfpack-5lTvLWP): two wolves on two fake machines (playing workerd) that record the command frames.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { LINK_PROTOCOL_VERSION, parseLinkFrame, type LinkFrame } from "@wolfpack/protocol";
import { createHubServer, type HubServer } from "../../server.js";
import { FIXTURE_DOMAIN } from "../../testing/fixture.js";
import { bearer, mintScopedWorkerToken, registerWolfOnHost, wolfCast } from "../../testing/tokens.js";
import { createTokenStore } from "../auth/auth.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const w of sockets.splice(0)) w.terminate();
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function eventually(cond: () => unknown, what: string): Promise<void> {
  const end = Date.now() + 5000;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(15);
  }
}

async function setup(opts: { messageRetryMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hubd-wmsg-"));
  tmp.push(dir);
  const hub = await createHubServer({ dataDir: dir, authPollMs: 30, curator: { enabled: false }, ...opts });
  servers.push(hub);
  const cast = await wolfCast(hub, ["alpha", "beta"], FIXTURE_DOMAIN);
  const req = async (who: Record<string, string>, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${hub.url}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...who },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  /** `thread` is the sender's home unless the body says otherwise. */
  const post = (body: object, from = "alpha", who = cast.wolves.alpha!) => req(who, "POST", `/v1/wolves/${from}/messages`, { thread: `${from}/home`, ...body });
  const messages = async () => (await req(cast.operator, "GET", "/v1/messages")).body.messages;
  async function machine(wolf: string) {
    const ws = new WebSocket(hub.url.replace("http", "ws") + "/v1/link", { headers: { Authorization: cast.wolves[wolf]!.Authorization! } });
    sockets.push(ws);
    const frames: LinkFrame[] = [];
    const wolfd = { up: true };
    ws.on("message", (d) => {
      const p = parseLinkFrame(d.toString());
      if (!p.ok) return;
      frames.push(p.frame);
      if (p.frame.t === "cmd" && p.frame.kind.startsWith("message."))
        ws.send(
          JSON.stringify(
            wolfd.up
              ? { t: "cmd.result", id: p.frame.id, ok: true, data: { status: "accepted" } }
              : { t: "cmd.result", id: p.frame.id, ok: false, code: "internal", message: "the wolf could not take it" },
          ),
        );
    });
    await new Promise<void>((res, rej) => (ws.once("open", () => res()), ws.once("error", rej)));
    ws.send(
      JSON.stringify({
        t: "hello",
        v: LINK_PROTOCOL_VERSION,
        hostId: `h-${wolf}`,
        laptop: false,
        wolves: [{ name: wolf, domains: [FIXTURE_DOMAIN] }],
        kbRevisions: {},
        commands: ["message.deliver", "message.decided"],
      }),
    );
    await eventually(() => frames.some((f) => f.t === "welcome"), "welcome");
    return {
      wolfd,
      report: () => ws.send(JSON.stringify({ t: "report", entries: [] })),
      cmds: () => (frames.filter((f) => f.t === "cmd") as Extract<LinkFrame, { t: "cmd" }>[]).map((f) => ({ kind: f.kind, args: f.args })),
    };
  }
  return { hub, cast, req, post, messages, machine };
}

describe("wolf messages on the hub", () => {
  it("holds a posted message as pending, and delivers it to the recipient's machine only after the owner sends it", async () => {
    const s = await setup();
    const alpha = await s.machine("alpha");
    const beta = await s.machine("beta");
    const made = await s.post({ to: "beta", text: "hello beta", thread: "alpha/home" });
    expect(made.status).toBe(201);
    const id = made.body.message.id;
    expect(made.body.message).toMatchObject({ from: "alpha", to: "beta", status: "pending", fromThread: "alpha/home" });
    await sleep(100);
    expect(beta.cmds()).toEqual([]);

    const sent = await s.req(s.cast.operator, "POST", `/v1/messages/${id}/send`);
    expect(sent.body.message.status).toBe("sent");
    await eventually(async () => (await s.messages())[0].deliveredAt && (await s.messages())[0].notifiedAt, "delivered and notified");
    expect(beta.cmds()).toEqual([{ kind: "message.deliver", args: { id, from: "alpha", to: "beta", text: "hello beta" } }]);
    expect(alpha.cmds()).toEqual([{ kind: "message.decided", args: { id, from: "alpha", decision: "sent" } }]);
  });

  it("delivers when the promoted request is approved, and closes the message with it", async () => {
    const s = await setup();
    const beta = await s.machine("beta");
    const id = (await s.post({ to: "beta", text: "via approval" })).body.message.id;
    const promoted = await s.req(s.cast.wolves.alpha!, "POST", `/v1/messages/${id}/promote`);
    expect(promoted.body.request).toMatchObject({ kind: "message", messageId: id, status: "pending", requestedBy: { wolf: "alpha" } });
    const rid = promoted.body.request.id;
    const needs = await s.req(s.cast.operator, "GET", "/v1/needs-you?include=message");
    expect(needs.body.items).toMatchObject([{ kind: "approval", approvalKind: "message", requestId: rid }]);
    const done = await s.req(s.cast.operator, "POST", `/v1/work/requests/${rid}/approve`);
    expect(done.body.request).toMatchObject({ status: "approved" });
    await eventually(() => beta.cmds().length === 1, "deliver command");
    expect((await s.messages())[0]).toMatchObject({ status: "sent", requestId: rid });
    expect((await s.req(s.cast.operator, "POST", `/v1/work/requests/${rid}/reject`)).status).toBe(400);
  });

  it("delivers nothing for a declined message and tells the sender's machine", async () => {
    const s = await setup();
    const alpha = await s.machine("alpha");
    const beta = await s.machine("beta");
    const id = (await s.post({ to: "beta", text: "no" })).body.message.id;
    await s.req(s.cast.operator, "POST", `/v1/messages/${id}/decline`, { reason: "not now" });
    await eventually(() => alpha.cmds().length === 1, "decided command");
    expect(alpha.cmds()).toEqual([{ kind: "message.decided", args: { id, from: "alpha", decision: "declined", reason: "not now" } }]);
    expect(beta.cmds()).toEqual([]);
  });

  it("refuses unknown wolves, a message to itself, a non-home thread and another host's wolf", async () => {
    const s = await setup();
    expect((await s.post({ to: "nobody", text: "x" })).status).toBe(404);
    expect((await s.post({ to: "beta", text: "x" }, "nobody")).status).toBe(404);
    expect((await s.post({ to: "alpha", text: "x" })).status).toBe(400);
    expect((await s.post({ to: "beta", text: "x", thread: "alpha/work-demo-aaaa111" })).status).toBe(400);
    expect((await s.post({ to: "beta", text: "x" }, "alpha", s.cast.wolves.beta!)).status).toBe(403);
    expect((await s.post({ to: "beta", text: "x" }, "alpha", s.cast.operator)).status).toBe(403); // not even the owner posts as a wolf
    expect((await s.post({ to: "beta", text: "x".repeat(4001) })).status).toBe(400);
    expect(await s.messages()).toEqual([]);
  });

  it("refuses a worker token on send, decline and the list, and another host on promote", async () => {
    const s = await setup();
    const id = (await s.post({ to: "beta", text: "x" })).body.message.id;
    for (const path of [`/v1/messages/${id}/send`, `/v1/messages/${id}/decline`])
      for (const who of [s.cast.wolves.alpha!, s.cast.wolves.beta!]) expect((await s.req(who, "POST", path)).status).toBe(403);
    expect((await s.req(s.cast.wolves.alpha!, "GET", "/v1/messages")).status).toBe(403);
    expect((await s.req(s.cast.wolves.beta!, "POST", `/v1/messages/${id}/promote`)).status).toBe(403);
    expect((await s.messages())[0].status).toBe("pending");
  });

  it("delivers to an offline recipient when its machine says hello, exactly once", async () => {
    const s = await setup();
    const id = (await s.post({ to: "beta", text: "later" })).body.message.id;
    await s.req(s.cast.operator, "POST", `/v1/messages/${id}/send`);
    const beta = await s.machine("beta");
    await eventually(async () => (await s.messages())[0].deliveredAt, "delivered");
    const again = await s.machine("beta");
    await sleep(200);
    expect(beta.cmds().filter((c) => c.kind === "message.deliver")).toHaveLength(1);
    expect(again.cmds()).toEqual([]);
  });

  it("delivers on a later report frame when the recipient's wolfd was down at the send", async () => {
    const s = await setup({ messageRetryMs: 50 });
    const beta = await s.machine("beta");
    beta.wolfd.up = false;
    const id = (await s.post({ to: "beta", text: "x" })).body.message.id;
    await s.req(s.cast.operator, "POST", `/v1/messages/${id}/send`);
    await eventually(() => beta.cmds().length === 1, "first try");
    beta.wolfd.up = true;
    await eventually(async () => {
      beta.report();
      await sleep(60);
      return (await s.messages())[0].deliveredAt;
    }, "delivered after a report");
  });

  it("cuts a long decline reason so the sender's machine can still be told", async () => {
    const s = await setup();
    const alpha = await s.machine("alpha");
    const id = (await s.post({ to: "beta", text: "x" })).body.message.id;
    const rid = (await s.req(s.cast.wolves.alpha!, "POST", `/v1/messages/${id}/promote`)).body.request.id;
    await s.req(s.cast.operator, "POST", `/v1/work/requests/${rid}/reject`, { reason: "n".repeat(600) });
    await eventually(async () => (await s.messages())[0].notifiedAt, "notified");
    expect(alpha.cmds()).toEqual([{ kind: "message.decided", args: { id, from: "alpha", decision: "declined", reason: "n".repeat(500) } }]);
  });

  it("announces each step of a message to the owner's event stream, with its id and status and never its text", async () => {
    const s = await setup();
    // An older hub has no message events: a console asks for them only when the list says so.
    expect((await s.req(s.cast.operator, "GET", "/v1/messages")).body.live).toBe(true);
    const ctl = new AbortController();
    const stream = await fetch(`${s.hub.url}/v1/events?types=message.*`, { headers: s.cast.operator, signal: ctl.signal });
    expect(stream.status).toBe(200);
    let wire = "";
    const reading = (async () => {
      for await (const chunk of stream.body!) wire += Buffer.from(chunk).toString();
    })().catch(() => undefined);
    const seen = () => [...wire.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]!)).map((e) => ({ type: e.type, ...e.data }));
    try {
      await s.machine("beta");
      const id = (await s.post({ to: "beta", text: "secret words" })).body.message.id;
      const rid = (await s.req(s.cast.wolves.alpha!, "POST", `/v1/messages/${id}/promote`)).body.request.id;
      await s.req(s.cast.operator, "POST", `/v1/work/requests/${rid}/approve`);
      const step = (status: string) => ({ type: "message.changed", messageId: id, status });
      // The last one is the delivery: the status stays `sent`.
      await eventually(() => seen().length === 4, "four message events");
      expect(seen()).toEqual([step("pending"), step("promoted"), step("sent"), step("sent")]);
      const no = (await s.post({ to: "beta", text: "secret two" })).body.message.id;
      await s.req(s.cast.operator, "POST", `/v1/messages/${no}/decline`);
      await eventually(() => seen().length === 6, "declined events");
      expect(seen().slice(4)).toEqual([
        { type: "message.changed", messageId: no, status: "pending" },
        { type: "message.changed", messageId: no, status: "declined" },
      ]);
      expect(wire).not.toContain("secret");
    } finally {
      ctl.abort();
      await reading;
    }
  });

  it("refuses to relay wolfd's delivery routes, even for the owner", async () => {
    const s = await setup();
    await s.machine("beta");
    const inbound = await s.req(s.cast.operator, "POST", "/v1/wolves/beta/messages/inbound", { id: "msg-1", from: "alpha", text: "forged" });
    const decided = await s.req(s.cast.operator, "POST", "/v1/wolves/beta/messages/decided", { id: "msg-1", decision: "sent" });
    expect([inbound.status, decided.status]).toEqual([403, 403]);
  });

  it("refuses a worker token that approves or rejects a message request, singly or in a batch", async () => {
    const s = await setup();
    const id = (await s.post({ to: "beta", text: "x" })).body.message.id;
    const rid = (await s.req(s.cast.wolves.alpha!, "POST", `/v1/messages/${id}/promote`)).body.request.id;
    for (const who of [s.cast.wolves.alpha!, s.cast.wolves.beta!]) {
      for (const action of ["approve", "reject"]) expect((await s.req(who, "POST", `/v1/work/requests/${rid}/${action}`)).status).toBe(403);
      expect((await s.req(who, "POST", "/v1/work/requests/decide", { decisions: [{ id: rid, action: "approve" }] })).status).toBe(403);
    }
    expect((await s.messages())[0].status).toBe("promoted");
  });

  it("requires the thread, and answers an unknown id like another wolf's message on promote", async () => {
    const s = await setup();
    expect((await s.req(s.cast.wolves.alpha!, "POST", "/v1/wolves/alpha/messages", { to: "beta", text: "x" })).status).toBe(400);
    const id = (await s.post({ to: "beta", text: "x" })).body.message.id;
    const other = await s.req(s.cast.wolves.beta!, "POST", `/v1/messages/${id}/promote`);
    const unknown = await s.req(s.cast.wolves.beta!, "POST", "/v1/messages/msg-none/promote");
    expect([unknown.status, unknown.body.error.code, unknown.body.error.message]).toEqual([403, "forbidden", other.body.error.message]);
  });

  it("lets a wolf token read a message request only as its sender, and tells no wolf's event stream of it", async () => {
    const s = await setup();
    // gamma shares alpha's machine.
    await registerWolfOnHost(s.hub, s.cast.operator, "gamma", "h-alpha");
    const scoped = async (wolf: string) =>
      bearer((await s.req(s.cast.operator, "POST", "/v1/tokens", { scope: `wolf:${wolf}@h-alpha`, label: wolf })).body.signedToken);
    const [alpha, gamma] = [await scoped("alpha"), await scoped("gamma")];
    const ctl = new AbortController();
    const listen = async (who: Record<string, string>) => {
      const stream = await fetch(`${s.hub.url}/v1/events?types=request.*`, { headers: who, signal: ctl.signal });
      expect(stream.status).toBe(200);
      const heard = { wire: "" };
      void (async () => {
        for await (const chunk of stream.body!) heard.wire += Buffer.from(chunk).toString();
      })().catch(() => undefined);
      return heard;
    };
    try {
      const [atOwner, atGamma] = [await listen(s.cast.operator), await listen(gamma)];
      const id = (await s.post({ to: "beta", text: "secret words" })).body.message.id;
      const rid = (await s.req(alpha, "POST", `/v1/messages/${id}/promote`)).body.request.id;
      const other = await s.req(gamma, "GET", `/v1/work/requests/${rid}?include=message`);
      expect([other.status, other.body.error.message]).toEqual([403, "not your request"]);
      expect((await s.req(alpha, "GET", `/v1/work/requests/${rid}`)).body.request.text).toBe("secret words");
      await s.req(s.cast.operator, "POST", `/v1/work/requests/${rid}/approve`);
      await eventually(() => atOwner.wire.includes("request.decided"), "the owner's events");
      await sleep(50);
      expect(atGamma.wire).not.toContain(rid);
    } finally {
      ctl.abort();
    }
  });

  it("shows a device that is not the owner's a message request without its text, and lets it create, read or decide nothing", async () => {
    const s = await setup();
    const store = createTokenStore(s.hub.dataDir);
    const device = bearer(store.redeem(store.mintPairingCode({ kind: "browser" }).code, "guest", "browser").token);
    const id = (await s.post({ to: "beta", text: "secret words" })).body.message.id;
    const rid = (await s.req(s.cast.wolves.alpha!, "POST", `/v1/messages/${id}/promote`)).body.request.id;
    const hidden = { id: rid, from: "alpha", to: "beta", text: "Only an owner device can read this message." };
    expect((await s.req(device, "GET", "/v1/work/requests?include=message")).body.requests).toMatchObject([hidden]);
    expect((await s.req(device, "GET", `/v1/work/requests/${rid}`)).body.request).toMatchObject(hidden);
    expect((await s.post({ to: "beta", text: "x" }, "alpha", device)).status).toBe(403);
    expect((await s.req(device, "GET", "/v1/messages")).status).toBe(403);
    for (const path of [`/v1/messages/${id}/send`, `/v1/messages/${id}/decline`, `/v1/work/requests/${rid}/approve`])
      expect((await s.req(device, "POST", path)).status, path).toBe(403);
    expect((await s.req(device, "POST", "/v1/work/requests/decide", { decisions: [{ id: rid, action: "approve" }] })).status).toBe(403);
    expect((await s.messages())[0].status).toBe("promoted");
  });

  it("refuses a caller with no credential on every message route", async () => {
    const s = await setup();
    const id = (await s.post({ to: "beta", text: "x" })).body.message.id;
    expect((await s.post({ to: "beta", text: "y" }, "alpha", {})).status).toBe(401);
    expect((await s.req({}, "GET", "/v1/messages")).status).toBe(401);
    for (const verb of ["send", "decline", "promote"]) expect((await s.req({}, "POST", `/v1/messages/${id}/${verb}`)).status, verb).toBe(401);
    expect((await s.messages()).map((m: { status: string }) => m.status)).toEqual(["pending"]);
  });

  it("gives a message request only to a client that asks, in the list and in needs-you, with counts to match", async () => {
    const s = await setup();
    const id = (await s.post({ to: "beta", text: "x" })).body.message.id;
    const rid = (await s.req(s.cast.wolves.alpha!, "POST", `/v1/messages/${id}/promote`)).body.request.id;
    const get = async (path: string) => (await s.req(s.cast.operator, "GET", path)).body;
    expect((await get("/v1/work/requests")).requests).toEqual([]);
    expect((await get("/v1/work/requests?include=message")).requests).toMatchObject([{ id: rid, kind: "message" }]);
    expect(await get("/v1/needs-you")).toMatchObject({ items: [], counts: { total: 0, approval: 0 } });
    expect(await get("/v1/needs-you?include=message")).toMatchObject({ items: [{ requestId: rid }], counts: { total: 1, approval: 1 } });
  });

  it("lets no machine or legacy host token read a message request, the sender's machine included", async () => {
    const s = await setup();
    const id = (await s.post({ to: "beta", text: "x" })).body.message.id;
    const rid = (await s.req(s.cast.wolves.alpha!, "POST", `/v1/messages/${id}/promote`)).body.request.id;
    for (const who of [s.cast.wolves.alpha!, bearer(mintScopedWorkerToken(s.hub.dataDir, "h-alpha"))]) {
      const got = await s.req(who, "GET", `/v1/work/requests/${rid}`);
      expect([got.status, got.body.error?.message]).toEqual([403, "not your request"]);
    }
  });

  it("hides the text on a message card in needs-you from a device that is not the owner's", async () => {
    const s = await setup();
    const store = createTokenStore(s.hub.dataDir);
    const device = bearer(store.redeem(store.mintPairingCode({ kind: "browser" }).code, "guest", "browser").token);
    const card = {
      tool: "message_wolf",
      title: "alpha → beta",
      fields: [{ id: "confirm", kind: "confirm", label: "Send this message to beta?", description: "secret words" }],
      meta: { row: "message", messageId: "msg-1", from: "alpha", to: "beta", text: "secret words" },
    };
    const ws = new WebSocket(s.hub.url.replace("http", "ws") + "/v1/link", { headers: { Authorization: s.cast.wolves.alpha!.Authorization! } });
    sockets.push(ws);
    ws.on("message", (d) => {
      const p = parseLinkFrame(d.toString());
      if (!p.ok) return;
      if (p.frame.t === "welcome") ws.send(JSON.stringify({ t: "report", entries: [] }));
      if (p.frame.t !== "req") return;
      const body = p.frame.path.includes("/cards")
        ? { cards: [{ callId: "c1", threadId: "alpha/home", raisedAt: "2026-12-01T10:00:00Z", card }] }
        : { threads: [] };
      ws.send(JSON.stringify({ t: "res", id: p.frame.id, status: 200, headers: { "content-type": "application/json" } }));
      ws.send(JSON.stringify({ t: "chunk", id: p.frame.id, seq: 0, enc: "b64", data: Buffer.from(JSON.stringify(body)).toString("base64") }));
      ws.send(JSON.stringify({ t: "end", id: p.frame.id }));
    });
    await new Promise<void>((res, rej) => (ws.once("open", () => res()), ws.once("error", rej)));
    ws.send(
      JSON.stringify({
        t: "hello",
        v: LINK_PROTOCOL_VERSION,
        hostId: "h-alpha",
        laptop: false,
        wolves: [{ name: "alpha", domains: [FIXTURE_DOMAIN] }],
        kbRevisions: {},
        commands: [],
      }),
    );
    const read = async (who: Record<string, string>) => (await s.req(who, "GET", "/v1/needs-you")).body.items;
    await eventually(async () => (await read(s.cast.operator)).length === 1, "the card");
    expect((await read(s.cast.operator))[0].card).toEqual(card);
    const [hidden] = await read(device);
    expect(JSON.stringify(hidden)).not.toContain("secret");
    expect(hidden.card.meta.text).toBe("Only an owner device can read this message.");
  });
});
