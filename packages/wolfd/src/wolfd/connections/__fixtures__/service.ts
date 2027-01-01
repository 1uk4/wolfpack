import { createHash } from "node:crypto";
import http from "node:http";
import { connectServiceOn } from "@wolfpack/gateway/client";
import type { ConnectionsOptions } from "@wolfpack/connections";

export interface SignInState {
  valid: Set<string>;
  issued: number;
  life: number | undefined;
  grants: string[];
  refuseRefresh: boolean;
  refuseCalls: boolean;
  revokeStatus: number;
  revoked: string[];
  codes: Map<string, string>;
  granted: string | undefined;
  holdRefresh: Promise<void> | undefined;
  tokenAnswer?: { status: number; body: string; headers?: Record<string, string> };
  registerStatus?: number;
}

export const signInState = (): SignInState => ({
  valid: new Set(),
  issued: 0,
  life: undefined,
  grants: [],
  refuseRefresh: false,
  refuseCalls: false,
  revokeStatus: 200,
  revoked: [],
  codes: new Map(),
  granted: undefined,
  holdRefresh: undefined,
});

export function signInAt(signIn: SignInState, address: string, issuer: string): string {
  const asked = new URL(address);
  const code = `code-secret-${signIn.codes.size}-${Math.random().toString(36).slice(2)}`;
  signIn.codes.set(code, asked.searchParams.get("code_challenge") ?? "");
  const back = new URL(asked.searchParams.get("redirect_uri") ?? "");
  for (const [name, value] of Object.entries({ code, state: asked.searchParams.get("state") ?? "", iss: issuer })) back.searchParams.set(name, value);
  return back.href;
}

async function authServer(s: SignInState, origin: string, path: string, body: string, res: http.ServerResponse): Promise<void> {
  const reply = (status: number, value: object) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(value));
  };
  if (path === "/meta") return reply(200, { resource: `${origin}/mcp`, authorization_servers: [origin], scopes_supported: ["read"] });
  if (path === "/.well-known/oauth-authorization-server")
    return reply(200, {
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin}/token`,
      registration_endpoint: `${origin}/register`,
      revocation_endpoint: `${origin}/revoke`,
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
    });
  if (path === "/register" && s.registerStatus) return void res.writeHead(s.registerStatus).end();
  if (path === "/register") return reply(201, { ...JSON.parse(body), client_id: "registered-client" });
  const form = new URLSearchParams(body);
  if (path === "/revoke") {
    s.revoked.push(form.get("token") ?? "");
    return void res.writeHead(s.revokeStatus).end();
  }
  if (path !== "/token") return void res.writeHead(404).end();
  const grant = form.get("grant_type") ?? "";
  s.grants.push(grant);
  if (grant === "refresh_token") await s.holdRefresh;
  if (grant === "refresh_token" && s.refuseRefresh) return reply(400, { error: "invalid_grant" });
  if (s.tokenAnswer) return void res.writeHead(s.tokenAnswer.status, s.tokenAnswer.headers).end(s.tokenAnswer.body);
  if (grant === "authorization_code") {
    const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
    if (s.codes.get(form.get("code") ?? "") !== challenge) return reply(400, { error: "invalid_grant" });
  }
  const n = ++s.issued;
  const life = s.life ?? 3600;
  s.life = undefined;
  s.valid.add(`access-secret-${n}`);
  reply(200, { token_type: "Bearer", access_token: `access-secret-${n}`, refresh_token: `refresh-secret-${n}`, expires_in: life, scope: s.granted });
}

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
    signIn: undefined as SignInState | undefined,
  };
  let origin = "";
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const signIn = state.signIn;
    if (signIn && req.url !== "/mcp") return void authServer(signIn, origin, req.url ?? "", raw, res);
    const bearer = String(req.headers.authorization).replace("Bearer ", "");
    if (signIn && !signIn.valid.has(bearer)) return void res.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${origin}/meta", scope="read"` }).end();
    if (req.method !== "POST") return void res.writeHead(200).end();
    if (state.rejected.has(bearer)) return void res.writeHead(401).end();
    const rpc = JSON.parse(raw) as { method: string; id?: number };
    if (rpc.method === "tools/call") state.calls++;
    if (rpc.method === "tools/call" && signIn?.refuseCalls) return void res.writeHead(401).end();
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
  origin = `http://svc.test:${(server.address() as { port: number }).port}`;
  const network = { resolve: async () => [{ address: "10.0.0.5", family: 4 }], dial: () => "127.0.0.1", localAddresses: () => [] };
  const connect: ConnectionsOptions["connect"] = (options) => connectServiceOn(network, { ...options, timeoutMs: 3000 });
  return {
    state,
    network,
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
