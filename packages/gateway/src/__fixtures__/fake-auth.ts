import { createHash, randomUUID } from "node:crypto";
import http from "node:http";
import { json } from "../testing/index.js";

interface Received {
  path: string;
  method: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

export interface FakeAuthOptions {
  resource?: Record<string, unknown> | ((origin: string) => Record<string, unknown>);
  server?: Record<string, unknown>;
  challenge?: boolean | string;
  register?: [number, Record<string, unknown>?];
  token?: (form: URLSearchParams, res: http.ServerResponse) => void;
  granted?: Record<string, unknown>;
  page?: string;
}

export async function fakeAuth(options: FakeAuthOptions = {}) {
  const seen: Received[] = [];
  const codes = new Map<string, string>();
  let origin = "";
  const of = (resource: FakeAuthOptions["resource"]) => (typeof resource === "function" ? resource(origin) : resource);
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const path = req.url ?? "";
    seen.push({ path, method: req.method ?? "", headers: req.headers, body });
    const metadata = "/.well-known/oauth-protected-resource/mcp";
    if (path === options.page) return void res.writeHead(200).end("<html></html>");
    if (path === "/mcp") {
      const asked = typeof options.challenge === "string" ? options.challenge : "read write";
      const named = options.challenge === false ? "" : ` resource_metadata="${origin}/meta", scope="${asked}"`;
      return void res.writeHead(401, { "www-authenticate": `Bearer${named}` }).end();
    }
    if (path === (options.challenge === false ? metadata : "/meta"))
      return json(res, 200, { resource: `${origin}/mcp`, authorization_servers: [origin], scopes_supported: ["read"], ...of(options.resource) });
    if (path === "/.well-known/oauth-authorization-server")
      return json(res, 200, {
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        registration_endpoint: `${origin}/register`,
        revocation_endpoint: `${origin}/revoke`,
        code_challenge_methods_supported: ["S256"],
        authorization_response_iss_parameter_supported: true,
        ...options.server,
      });
    if (path === "/register") {
      const [status, extra] = options.register ?? [201];
      return json(res, status, { ...JSON.parse(body), client_id: "registered-client", ...extra });
    }
    if (path === "/revoke") return void res.writeHead(200).end();
    if (path === "/token") {
      const form = new URLSearchParams(body);
      if (options.token) return options.token(form, res);
      if (form.get("grant_type") === "authorization_code") {
        const code = form.get("code") ?? "";
        const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
        if (codes.get(code) !== challenge) return json(res, 400, { error: "invalid_grant" });
        codes.delete(code);
      }
      return json(res, 200, { token_type: "Bearer", access_token: "access-secret", refresh_token: "refresh-secret", expires_in: 3600, ...options.granted });
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://svc.test:${(server.address() as { port: number }).port}`;
  return {
    origin,
    url: `${origin}/mcp`,
    seen,
    asked: (path: string) => seen.filter((s) => s.path === path),
    authorize(address: string, extra: Record<string, string> = {}) {
      const asked = new URL(address);
      const code = `code-secret-${randomUUID()}`;
      codes.set(code, asked.searchParams.get("code_challenge") ?? "");
      const back = new URL(asked.searchParams.get("redirect_uri") ?? "");
      for (const [name, value] of Object.entries({ code, state: asked.searchParams.get("state") ?? "", iss: origin, ...extra }))
        back.searchParams.set(name, value);
      return back.href;
    },
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
