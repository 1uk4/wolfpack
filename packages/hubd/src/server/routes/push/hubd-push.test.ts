import { createECDH, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { LINK_PROTOCOL_VERSION, PushStatusSchema, parseLinkFrame } from "@wolfpack/protocol";
import { createTokenStore } from "../../../services/auth/auth.js";
import { createHubServer, type HubServer } from "../../../server.js";
import { packSeeder } from "../../../testing/pack-seed.js";
import { OP, seedTokens, workerHeaders } from "../../../testing/tokens.js";

let dir = "";
let hub: HubServer;
let socket: WebSocket | undefined;
let pushed: string[] = [];
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "hubd-push-routes-"));
  seedTokens(dir, ["h-alpha"]);
  pushed = [];
  hub = await createHubServer({ dataDir: dir, port: 0, pushTransport: async (url) => (pushed.push(url), 201) });
});
afterEach(async () => {
  socket?.terminate();
  socket = undefined;
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

const call = (method: string, path: string, headers: Record<string, string> = OP, body?: unknown) =>
  fetch(hub.url + path, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
const subscription = (endpoint: string) => {
  const e = createECDH("prime256v1");
  e.generateKeys();
  return { endpoint, keys: { p256dh: e.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") } };
};
const status = async (headers = OP) => PushStatusSchema.parse(await (await call("GET", "/v1/push", headers)).json());
const device = () => {
  const s = createTokenStore(dir);
  return { Authorization: `Bearer ${s.redeem(s.mintPairingCode({ kind: "browser" }).code, "phone", "browser").token}` };
};

async function machine() {
  let cards: unknown[] = [];
  await packSeeder(hub.url, OP).wolf("alpha", { domains: [] });
  const ws = (socket = new WebSocket(hub.url.replace("http", "ws") + "/v1/link", { headers: workerHeaders("h-alpha") }));
  ws.on("message", (d) => {
    const p = parseLinkFrame(d.toString());
    if (!p.ok || p.frame.t !== "req") return;
    const { id, path } = p.frame;
    const body = path.endsWith("/cards") ? { cards } : { threads: [] };
    ws.send(JSON.stringify({ t: "res", id, status: 200, headers: {} }));
    ws.send(JSON.stringify({ t: "chunk", id, seq: 0, enc: "b64", data: Buffer.from(JSON.stringify(body)).toString("base64") }));
    ws.send(JSON.stringify({ t: "end", id }));
  });
  await new Promise((res, rej) => (ws.once("open", res), ws.once("error", rej)));
  ws.send(
    JSON.stringify({ t: "hello", v: LINK_PROTOCOL_VERSION, hostId: "h-alpha", laptop: false, wolves: [{ name: "alpha", domains: [] }], kbRevisions: {} }),
  );
  const silent = async () => ((await (await call("GET", "/v1/needs-you")).json()) as { stale: string[] }).stale;
  await expect.poll(silent, { timeout: 8000 }).toEqual([]);
  return {
    async raise() {
      cards = [
        { callId: "c1", threadId: "alpha/home", raisedAt: new Date().toISOString(), card: { tool: "ask", fields: [{ id: "q", kind: "text", label: "Q" }] } },
      ];
      const event = { v: 1, id: "e1", pack: "", ts: 1, ttlMs: 60_000, actor: { kind: "wolf", wolf: "alpha" }, verb: "needs-you" };
      expect((await call("POST", "/v1/activity", workerHeaders("h-alpha"), { v: 1, events: [event] })).status).toBe(202);
    },
  };
}

describe("/v1/push", () => {
  it("keeps each device's subscription to itself", async () => {
    const phone = device();
    expect((await call("PUT", "/v1/push/subscription", phone, subscription("https://web.push.apple.com/phone"))).status).toBe(204);
    expect((await status(phone)).subscribed).toBe(true);
    expect(await status()).toEqual({ publicKey: (await status(phone)).publicKey, subscribed: false });
    await call("DELETE", "/v1/push/subscription");
    expect((await status(phone)).subscribed).toBe(true);
    expect((await call("DELETE", "/v1/push/subscription", phone)).status).toBe(204);
    expect((await status(phone)).subscribed).toBe(false);
  });

  it("refuses a worker token, and a subscription that is not a push service's or has bad keys", async () => {
    expect((await call("GET", "/v1/push", workerHeaders("h-alpha"))).status).toBe(403);
    expect((await call("POST", "/v1/push/active", workerHeaders("h-alpha"))).status).toBe(403);
    expect((await call("PUT", "/v1/push/subscription", OP, subscription("https://127.0.0.1/x"))).status).toBe(400);
    const bad = { ...subscription("https://web.push.apple.com/x"), keys: { p256dh: "AAAA", auth: "AAAA" } };
    expect((await call("PUT", "/v1/push/subscription", OP, bad)).status).toBe(400);
    expect((await status()).subscribed).toBe(false);
  });

  it("pushes a card raised after the device subscribed", async () => {
    const m = await machine();
    expect((await call("PUT", "/v1/push/subscription", OP, subscription("https://web.push.apple.com/op"))).status).toBe(204);
    await m.raise();
    await expect.poll(() => pushed, { timeout: 8000 }).toEqual(["https://web.push.apple.com/op"]);
  }, 12_000);
});
