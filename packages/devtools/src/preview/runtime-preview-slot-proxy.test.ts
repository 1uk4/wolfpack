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
});
