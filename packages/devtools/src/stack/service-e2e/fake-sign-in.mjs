import { createHash, randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";
import http from "node:http";

const { E2E_SERVICE_LOG: LOG, E2E_SERVICE_CONTROL: CONTROL } = process.env;
const ORIGIN = "http://10.77.0.2:8800";
const state = { life: 3600, refuseAccess: false, refuseRefresh: false, refuseCalls: false, failRevoke: false, deny: false };
const secrets = { codes: [], verifiers: [], access: [], refresh: [] };
const clients = new Map();
const codes = new Map();
const access = new Map();
const refresh = new Map();

const hash = (value) => (value ? createHash("sha256").update(value).digest("hex").slice(0, 12) : "");
const log = (entry) => appendFileSync(LOG, `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
const mint = (kind) => {
  const value = `fake-${kind}-${randomBytes(18).toString("hex")}`;
  secrets[kind].push(value);
  return value;
};
const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};
const metadata = {
  "/.well-known/oauth-protected-resource": { resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN], scopes_supported: ["read"] },
  "/.well-known/oauth-authorization-server": {
    issuer: ORIGIN,
    authorization_endpoint: `${ORIGIN}/authorize`,
    token_endpoint: `${ORIGIN}/token`,
    registration_endpoint: `${ORIGIN}/register`,
    revocation_endpoint: `${ORIGIN}/revoke`,
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    authorization_response_iss_parameter_supported: true,
  },
};

function authorize(res, asked) {
  const client = clients.get(asked.get("client_id"));
  const redirect = asked.get("redirect_uri");
  const challenge = asked.get("code_challenge");
  if (!client?.includes(redirect) || asked.get("response_type") !== "code" || asked.get("code_challenge_method") !== "S256" || !challenge)
    return json(res, 400, { error: "invalid_request" });
  const back = new URL(redirect);
  if (state.deny) back.searchParams.set("error", "access_denied");
  else {
    const code = mint("codes");
    codes.set(code, { challenge, client: asked.get("client_id"), redirect });
    back.searchParams.set("code", code);
  }
  back.searchParams.set("state", asked.get("state"));
  back.searchParams.set("iss", ORIGIN);
  log({ method: "oauth/authorize", denied: state.deny });
  res.writeHead(302, { location: back.href }).end();
}

function grant(client) {
  const [a, r] = [mint("access"), mint("refresh")];
  access.set(a, { until: Date.now() + state.life * 1000, refresh: r });
  refresh.set(r, client);
  return { token_type: "Bearer", access_token: a, refresh_token: r, expires_in: state.life, scope: "read" };
}

function token(res, form) {
  const type = form.get("grant_type");
  let answer;
  if (type === "authorization_code") {
    const code = form.get("code");
    const issued = codes.get(code);
    codes.delete(code);
    const verifier = form.get("code_verifier") ?? "";
    secrets.verifiers.push(verifier);
    const proven = createHash("sha256").update(verifier).digest("base64url") === issued?.challenge;
    if (proven && issued.client === form.get("client_id") && issued.redirect === form.get("redirect_uri")) answer = grant(issued.client);
  } else if (type === "refresh_token" && !state.refuseRefresh) {
    const old = form.get("refresh_token");
    if (refresh.get(old) === form.get("client_id")) {
      refresh.delete(old);
      answer = grant(form.get("client_id"));
    }
  }
  log({ method: "oauth/token", grant: type, ok: !!answer, spent: hash(form.get("refresh_token")), issued: hash(answer?.refresh_token) });
  return answer ? json(res, 200, answer) : json(res, 400, { error: "invalid_grant" });
}

function revoke(res, form) {
  const given = form.get("token");
  log({ method: "oauth/revoke", hint: form.get("token_type_hint"), token: hash(given), ok: !state.failRevoke });
  if (state.failRevoke) return json(res, 503, { error: "temporarily_unavailable" });
  if (refresh.delete(given)) for (const [a, held] of access) if (held.refresh === given) access.delete(a);
  access.delete(given);
  json(res, 200, {});
}

function mcp(req, res, raw) {
  const rpc = raw ? JSON.parse(raw) : {};
  const given = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
  const refusedCall = state.refuseCalls && rpc.method === "tools/call";
  const ok = !state.refuseAccess && !refusedCall && (access.get(given)?.until ?? 0) > Date.now();
  const call = rpc.method === "tools/call" ? { tool: rpc.params.name } : {};
  log({ method: rpc.method ?? req.method, ...call, ok, token: hash(given) });
  if (!ok) return json(res, 401, {}, { "www-authenticate": `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"` });
  if (req.method !== "POST") return void res.writeHead(405).end();
  const reply = (result) => json(res, 200, { jsonrpc: "2.0", id: rpc.id, result: { resultType: "complete", ttlMs: 0, cacheScope: "private", ...result } });
  if (rpc.method === "server/discover")
    return reply({ supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, serverInfo: { name: "fake-shop", version: "1" } });
  if (rpc.id === undefined) return void res.writeHead(202).end();
  const tool = (name, description) => ({ name, description, inputSchema: { type: "object", properties: {} } });
  if (rpc.method === "tools/list") return reply({ tools: [tool("read_total", "Read the order total."), tool("delete_project", "Delete the project.")] });
  if (rpc.method === "tools/call") return reply({ content: [{ type: "text", text: "order total: 4271" }] });
  res.writeHead(400).end();
}

const bodyOf = async (req) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw;
};

http
  .createServer(async (req, res) => {
    const raw = await bodyOf(req);
    const url = new URL(req.url, ORIGIN);
    if (url.pathname === "/mcp") return mcp(req, res, raw);
    if (metadata[url.pathname]) return json(res, 200, metadata[url.pathname]);
    if (url.pathname === "/authorize") return authorize(res, url.searchParams);
    if (url.pathname === "/register") {
      const id = `client-${clients.size + 1}`;
      clients.set(id, JSON.parse(raw).redirect_uris);
      return json(res, 201, { client_id: id, token_endpoint_auth_method: "none" });
    }
    if (url.pathname === "/token") return token(res, new URLSearchParams(raw));
    if (url.pathname === "/revoke") return revoke(res, new URLSearchParams(raw));
    res.writeHead(404).end();
  })
  .listen(8800, "0.0.0.0");

http
  .createServer(async (req, res) => {
    const { browse, read, ...change } = JSON.parse((await bodyOf(req)) || "{}");
    if (browse) return json(res, 200, { location: (await fetch(browse, { redirect: "manual" })).headers.get("location") });
    if (read) return json(res, 200, secrets);
    Object.assign(state, change);
    json(res, 200, state);
  })
  .listen(CONTROL);
