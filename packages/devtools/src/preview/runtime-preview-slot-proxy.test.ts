import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script
import { createSlotProxy } from "./runtime-preview-slot-proxy.mjs";

const open: http.Server[] = [];
const listen = async (s: http.Server) => {
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  open.push(s);
  return (s.address() as AddressInfo).port;
};
afterEach(() => open.splice(0).forEach((s) => s.close()));

describe("static-shell slot proxy", () => {
  it("serves the UI from next dev and sends /v1 to the hub with the slot token unless the browser has its own", async () => {
    const ui = await listen(http.createServer((_q, r) => r.end("UI")));
    const hub = await listen(http.createServer((q, r) => r.end(`hub ${q.url} auth=${q.headers.authorization ?? "none"}`)));
    const front = await listen(createSlotProxy({ ui: { host: "127.0.0.1", port: ui }, hub: { url: `http://127.0.0.1:${hub}`, token: "T1" } }));
    const get = (p: string, h: Record<string, string> = {}) => fetch(`http://127.0.0.1:${front}${p}`, { headers: h }).then((r) => r.text());
    expect(await get("/")).toBe("UI");
    expect(await get("/v1/health")).toBe("hub /v1/health auth=Bearer T1");
    expect(await get("/v1/health", { authorization: "Bearer own" })).toBe("hub /v1/health auth=Bearer own");
    expect(await get("/v1x")).toBe("UI");
  });

  it("reports every request, so a slot being browsed counts as used", async () => {
    let seen = 0;
    const ui = await listen(http.createServer((_q, r) => r.end("UI")));
    const front = await listen(createSlotProxy({ ui: { host: "127.0.0.1", port: ui }, hub: { url: "http://127.0.0.1:1" }, onRequest: () => seen++ }));
    await fetch(`http://127.0.0.1:${front}/`).then((r) => r.text());
    expect(seen).toBe(1);
  });

  it("serves a built export from disk (index.html for a navigation path, 404 for a missing asset or a path outside) and still sends /v1 to the hub", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slot-static-"));
    fs.writeFileSync(path.join(dir, "index.html"), "SHELL");
    fs.mkdirSync(path.join(dir, "_next"));
    fs.writeFileSync(path.join(dir, "_next", "a.js"), "JS");
    const hub = await listen(http.createServer((q, r) => r.end(`hub ${q.url}`)));
    const front = await listen(createSlotProxy({ staticDir: dir, hub: { url: `http://127.0.0.1:${hub}` } }));
    const get = (p: string) => fetch(`http://127.0.0.1:${front}${p}`).then(async (r) => [r.status, await r.text()]);
    expect(await get("/")).toEqual([200, "SHELL"]);
    expect(await get("/wolf/alpha")).toEqual([200, "SHELL"]);
    expect(await get("/_next/a.js")).toEqual([200, "JS"]);
    expect(await get("/_next/missing.js")).toEqual([404, "not found"]);
    expect(await get("/v1/health")).toEqual([200, "hub /v1/health"]);
    fs.rmSync(dir, { recursive: true });
  });

  it("cuts the browser's answer off when the hub drops it mid-stream, so the browser is not left waiting", async () => {
    let drop!: () => void;
    const hub = await listen(
      http.createServer((_q, r) => {
        r.writeHead(200, { "content-type": "text/event-stream" });
        r.write("data: one\n\n");
        drop = () => r.socket!.destroy();
      }),
    );
    const front = await listen(createSlotProxy({ ui: { host: "127.0.0.1", port: 1 }, hub: { url: `http://127.0.0.1:${hub}` } }));
    const res = await fetch(`http://127.0.0.1:${front}/v1/threads/t/stream`, { signal: AbortSignal.timeout(2000) });
    const reader = res.body!.getReader();
    await reader.read();
    drop();
    const next = await reader.read().then(
      () => "ended cleanly or went on",
      (e: Error) => (e.name === "TimeoutError" ? "still waiting" : "cut off"),
    );
    expect(next).toBe("cut off");
  });

  it("opens a fresh upstream connection for each API request and forwards the request body", async () => {
    let connections = 0;
    const hubServer = http.createServer((q, r) => {
      let body = "";
      q.on("data", (c) => (body += c));
      q.on("end", () => r.end(`hub ${q.method} ${q.url} body=${body}`));
    });
    hubServer.on("connection", () => connections++);
    const hub = await listen(hubServer);
    const front = await listen(createSlotProxy({ ui: { host: "127.0.0.1", port: 1 }, hub: { url: `http://127.0.0.1:${hub}` } }));
    const first = await fetch(`http://127.0.0.1:${front}/v1/threads`).then((r) => r.text());
    const second = await fetch(`http://127.0.0.1:${front}/v1/echo`, { method: "POST", body: "payload" }).then((r) => r.text());
    expect(first).toBe("hub GET /v1/threads body=");
    expect(second).toBe("hub POST /v1/echo body=payload");
    expect(connections).toBe(2);
  });

  it("refuses a foreign Host or Origin, on a page, an API call and an upgrade, before anything reaches an upstream", async () => {
    const reached: string[] = [];
    const upstream = () => {
      const s = http.createServer((q, r) => (reached.push(`${q.url} auth=${q.headers.authorization ?? "none"}`), r.end("up")));
      s.on(
        "upgrade",
        (q, sock) => (reached.push(`upgrade ${q.url}`), sock.end("HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n")),
      );
      return listen(s);
    };
    let seen = 0;
    const ui = await upstream();
    const hub = await upstream();
    const front = await listen(
      createSlotProxy({ ui: { host: "127.0.0.1", port: ui }, hub: { url: `http://127.0.0.1:${hub}`, token: "T1" }, onRequest: () => seen++ }),
    );
    const bad: Record<string, string>[] = [
      { Host: `other.example:${front}` },
      { Origin: "https://other.example" },
      { Origin: "null" },
      { Origin: "http://localhost:3000" },
      { "Sec-Fetch-Site": "same-site" },
      { "Sec-Fetch-Site": "cross-site" },
    ];
    for (const h of bad) {
      for (const p of ["/", "/v1/threads", "/v1/events"]) expect([p, h, await status(front, p, h)]).toEqual([p, h, 403]);
      for (const p of ["/_next/webpack-hmr", "/v1/link"])
        expect([p, h, await status(front, p, { ...h, Connection: "Upgrade", Upgrade: "websocket" })]).toEqual([p, h, 403]);
    }
    expect(reached).toEqual([]);
    expect(seen).toBe(0);

    // A local browser (any loopback name) and its live-reload socket, and a client with no Origin.
    for (const host of [`127.0.0.1:${front}`, `localhost:${front}`, `[::1]:${front}`]) expect(await status(front, "/v1/threads", { Host: host })).toBe(200);
    expect(await status(front, "/", { Origin: `http://127.0.0.1:${front}` })).toBe(200);
    expect(await status(front, "/v1/threads", { Origin: "http://localhost:3000", "Sec-Fetch-Site": "same-origin" })).toBe(200);
    const link = { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" };
    expect(await status(front, "/", link)).toBe(200);
    for (const api of ["/v1/threads", "/healthz"]) expect([api, await status(front, api, link)]).toEqual([api, 403]);
    for (const dest of ["iframe", "frame", "embed", "object"])
      expect([dest, await status(front, "/", { ...link, "Sec-Fetch-Dest": dest })]).toEqual([dest, 403]);
    expect(await status(front, "/_next/webpack-hmr", { Origin: `http://127.0.0.1:${front}`, Connection: "Upgrade", Upgrade: "websocket" })).toBe(101);
  });

  it("serves no static file to a foreign Host", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slot-host-"));
    fs.writeFileSync(path.join(dir, "index.html"), "SHELL");
    const front = await listen(createSlotProxy({ staticDir: dir, hub: { url: "http://127.0.0.1:1" } }));
    expect(await status(front, "/", { Host: "other.example" })).toBe(403);
    fs.rmSync(dir, { recursive: true });
  });
});

/** The status of one request with exactly these headers; fetch cannot set Host. */
function status(port: number, p: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, path: p, headers, agent: false }, (res) => (res.resume(), resolve(res.statusCode ?? 0)));
    r.on("upgrade", (res, socket) => (socket.destroy(), resolve(res.statusCode ?? 0)));
    r.on("error", reject);
    r.end();
  });
}
