import http from "node:http";
import { connectServiceOn } from "@wolfpack/gateway/client";
import type { ConnectionsOptions } from "../connections.js";

export async function fakeService() {
  const state = {
    rejected: new Set<string>(),
    hang: false,
    listed: 0,
    calls: 0,
    hold: {} as Record<string, Promise<void> | undefined>,
    waiting: [] as string[],
    onList: () => {},
    tools: [{ name: "read", inputSchema: { type: "object" } }] as object[],
  };
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (req.method !== "POST") return void res.writeHead(200).end();
    if (state.rejected.has(String(req.headers.authorization).replace("Bearer ", ""))) return void res.writeHead(401).end();
    const rpc = JSON.parse(raw) as { method: string; id?: number };
    if (rpc.method === "tools/call") state.calls++;
    if (state.hold[rpc.method]) {
      state.waiting.push(rpc.method);
      await state.hold[rpc.method];
    }
    const reply = (result: object) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { resultType: "complete", ttlMs: 0, cacheScope: "private", ...result } }));
    };
    if (rpc.method === "server/discover")
      return reply({ supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } });
    if (rpc.id === undefined) return void res.writeHead(202).end();
    if (rpc.method === "tools/call") {
      return reply({ content: [{ type: "text", text: "data" }] });
    }
    if (state.hang) return;
    state.listed++;
    state.onList();
    reply({ tools: state.tools });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://svc.test:${(server.address() as { port: number }).port}`;
  const network = { resolve: async () => [{ address: "10.0.0.5", family: 4 }], dial: () => "127.0.0.1", localAddresses: () => [] };
  const connect: ConnectionsOptions["connect"] = (options) => connectServiceOn(network, { ...options, timeoutMs: 3000 });
  return {
    state,
    origin,
    url: `${origin}/mcp`,
    connect,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
