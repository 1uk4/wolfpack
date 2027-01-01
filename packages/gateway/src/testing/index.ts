import http from "node:http";
import type { Network } from "../network.js";

export const KEY = "test-key-0123456789";

export const fakeNetwork = (address = "10.0.0.5"): Network => ({
  resolve: async () => [{ address, family: address.includes(":") ? 6 : 4 }],
  dial: () => "127.0.0.1",
  localAddresses: () => [],
});

interface Rpc {
  method: string;
  id?: number;
  params?: { name?: string; cursor?: string; arguments?: unknown };
}
type Hook = (req: http.IncomingMessage, res: http.ServerResponse, rpc: Rpc) => boolean | void;

export interface FakeOptions {
  era?: "old" | "new";
  hook?: Hook;
  tools?: (cursor: string | undefined) => { tools: unknown[]; nextCursor?: string };
  result?: (rpc: Rpc) => unknown;
}

export function json(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

export async function fakeService({ era = "new", hook, tools, result }: FakeOptions = {}) {
  const seen: { rpc: string | undefined; name: string | undefined; headers: http.IncomingHttpHeaders }[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const rpc: Rpc = raw ? JSON.parse(raw) : { method: req.method ?? "" };
    seen.push({ rpc: rpc.method, name: rpc.params?.name, headers: req.headers });
    if (hook?.(req, res, rpc) === true) return;
    if (req.method !== "POST") return void res.writeHead(200).end();
    const reply = (value: object, headers?: Record<string, string>) =>
      json(res, 200, { jsonrpc: "2.0", id: rpc.id, result: era === "new" ? { resultType: "complete", ...value } : value }, headers);
    const info = { name: "fake", version: "1" };
    if (rpc.method === "server/discover" && era === "new")
      return reply({ supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, serverInfo: info, ttlMs: 0, cacheScope: "private" });
    if (rpc.method === "initialize" && era === "old")
      return reply({ protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: info }, { "mcp-session-id": "s1" });
    if (rpc.id === undefined) return void res.writeHead(202).end();
    if (rpc.method === "tools/list")
      return reply({ ...(tools?.(rpc.params?.cursor) ?? { tools: [{ name: "read", inputSchema: { type: "object" } }] }), ttlMs: 0, cacheScope: "private" });
    if (rpc.method === "tools/call") return reply((result?.(rpc) as object) ?? { content: [{ type: "text", text: "data" }] });
    json(res, 400, { jsonrpc: "2.0", id: rpc.id, error: { code: -32000, message: "Bad Request: No valid session ID provided" } });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as { port: number }).port;
  const origin = `http://svc.test:${port}`;
  return {
    origin,
    url: `${origin}/mcp`,
    seen,
    open: () => new Promise<number>((done) => server.getConnections((_, n) => done(n))),
    count: (method: string | undefined) => seen.filter((s) => s.rpc === method).length,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
