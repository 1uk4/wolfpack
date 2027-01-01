import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script
import { createSlotProxy } from "./runtime-preview-slot-proxy.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slot-tls-"));
const trusted = tls.getCACertificates("default");
const open: http.Server[] = [];
const listen = async (s: http.Server) => {
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  open.push(s);
  return (s.address() as AddressInfo).port;
};
let key = "";
let cert = "";
beforeAll(() => {
  const args = "req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=hub -addext subjectAltName=IP:127.0.0.1".split(" ");
  execFileSync("openssl", [...args, "-keyout", path.join(dir, "key.pem"), "-out", path.join(dir, "cert.pem")], { stdio: "ignore" });
  key = fs.readFileSync(path.join(dir, "key.pem"), "utf8");
  cert = fs.readFileSync(path.join(dir, "cert.pem"), "utf8");
});
afterEach(() => {
  open.splice(0).forEach((s) => s.close());
  tls.setDefaultCACertificates(trusted);
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("static-shell slot proxy in front of an https hub", () => {
  it("sends an API request over TLS, and only to a hub whose certificate it trusts", async () => {
    const hub = await listen(https.createServer({ key, cert }, (q, r) => r.end(`hub ${q.url} auth=${q.headers.authorization ?? "none"}`)));
    const front = await listen(createSlotProxy({ ui: { host: "127.0.0.1", port: 1 }, hub: { url: `https://127.0.0.1:${hub}`, token: "T1" } }));
    const get = () => fetch(`http://127.0.0.1:${front}/v1/health`).then(async (r) => [r.status, await r.text()]);
    expect(await get()).toEqual([502, "slot upstream unavailable"]);
    tls.setDefaultCACertificates([...trusted, cert]);
    expect(await get()).toEqual([200, "hub /v1/health auth=Bearer T1"]);
  });

  it("opens an API upgrade over TLS under the hub's own name, and leaves the UI's upgrade on plain http", async () => {
    const accept = (server: http.Server, who: string) =>
      server.on("upgrade", (q, sock) =>
        sock.end(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\nX-Reached: ${who} ${q.url}\r\n\r\n`),
      );
    const ui = await listen(accept(http.createServer(), "ui"));
    const hub = await listen(accept(https.createServer({ key, cert }), "hub"));
    tls.setDefaultCACertificates([...trusted, cert]);
    const front = await listen(createSlotProxy({ ui: { host: "127.0.0.1", port: ui }, hub: { url: `https://127.0.0.1:${hub}` } }));
    const upgrade = (p: string) =>
      new Promise((resolve, reject) => {
        const r = http.request({
          host: "127.0.0.1",
          port: front,
          path: p,
          headers: { Host: `localhost:${front}`, Connection: "Upgrade", Upgrade: "websocket" },
          agent: false,
        });
        r.on("upgrade", (res, socket) => (socket.destroy(), resolve(res.headers["x-reached"])));
        r.on("error", reject);
        r.end();
      });
    expect(await upgrade("/v1/link")).toBe("hub /v1/link");
    expect(await upgrade("/_next/webpack-hmr")).toBe("ui /_next/webpack-hmr");
  });
});
