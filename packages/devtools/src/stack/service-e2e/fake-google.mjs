import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";

const { E2E_SERVICE_LOG: LOG, E2E_SERVICE_CONTROL: CONTROL, E2E_TLS_DIR: TLS, E2E_GOOGLE_CLIENT: CLIENT } = process.env;
const client = JSON.parse(CLIENT);
const REDIRECT = "http://127.0.0.1:47814/";
const EXTRA = "https://www.googleapis.com/auth/drive";
const defaults = { signIn: "exact", renewal: "exact", life: 3600, etag: '"1"' };
const state = { ...defaults };
const secrets = { codes: [], verifiers: [], access: [], refresh: [] };
const codes = new Map();
const access = new Map();
const refresh = new Map();

const mint = (kind) => {
  const value = `fake-${kind}-${randomBytes(18).toString("hex")}`;
  secrets[kind].push(value);
  return value;
};
const json = (res, status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
const scopeFor = (kind, scopes) => ({ exact: scopes, shorter: scopes.slice(0, -1), longer: [...scopes, EXTRA] })[kind]?.join(" ");

function browse(address) {
  const url = new URL(address);
  const q = url.searchParams;
  const fits =
    url.origin === "https://accounts.google.com" &&
    q.get("client_id") === client.id &&
    q.get("redirect_uri") === REDIRECT &&
    q.get("response_type") === "code" &&
    q.get("code_challenge_method") === "S256";
  if (!fits) throw new Error("not a sign-in address this fake accepts");
  const code = mint("codes");
  codes.set(code, { challenge: q.get("code_challenge"), scopes: q.get("scope").split(" ") });
  return `${REDIRECT}?${new URLSearchParams({ code, state: q.get("state"), iss: url.origin })}`;
}

function grant(kind, scopes, refreshToken) {
  const token = mint("access");
  access.set(token, Date.now() + state.life * 1000);
  const scope = scopeFor(state[kind], scopes);
  return {
    token_type: "Bearer",
    access_token: token,
    expires_in: state.life,
    ...(refreshToken ? { refresh_token: refreshToken } : {}),
    ...(scope === undefined ? {} : { scope }),
  };
}

function token(form) {
  if (form.get("client_id") !== client.id || form.get("client_secret") !== client.secret) return;
  if (form.get("grant_type") === "refresh_token") {
    const scopes = refresh.get(form.get("refresh_token"));
    return scopes && grant("renewal", scopes);
  }
  if (form.get("grant_type") !== "authorization_code") return;
  const issued = codes.get(form.get("code"));
  codes.delete(form.get("code"));
  const verifier = form.get("code_verifier") ?? "";
  secrets.verifiers.push(verifier);
  if (form.get("redirect_uri") !== REDIRECT || createHash("sha256").update(verifier).digest("base64url") !== issued?.challenge) return;
  const kept = mint("refresh");
  refresh.set(kept, issued.scopes);
  return grant("signIn", issued.scopes, kept);
}

const EVENT = {
  id: "ev1",
  etag: '"1"',
  summary: "Planning",
  status: "confirmed",
  eventType: "default",
  start: { dateTime: "2027-01-05T10:00:00Z" },
  end: { dateTime: "2027-01-05T11:00:00Z" },
  organizer: { email: "owner@example.com", self: true },
};
const API = {
  "gmail.googleapis.com GET /gmail/v1/users/me/messages": {},
  "gmail.googleapis.com POST /gmail/v1/users/me/drafts": { id: "draft1", message: { id: "message1" } },
  "www.googleapis.com GET /calendar/v3/calendars/primary/events": { items: [] },
  "www.googleapis.com POST /calendar/v3/calendars/primary/events": EVENT,
  "www.googleapis.com GET /calendar/v3/calendars/primary/events/ev1": EVENT,
  "www.googleapis.com PATCH /calendar/v3/calendars/primary/events/ev1": EVENT,
};

async function serve(req, res) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const host = req.headers.host;
  const url = new URL(req.url, `https://${host}`);
  const route = `${host} ${req.method} ${url.pathname}`;
  const done = (status, body, more) => {
    const written = url.pathname.startsWith("/calendar/") && raw ? JSON.parse(raw).attendees : undefined;
    const guests = written && { guests: written.map((a) => a.email) };
    const entry = { method: req.method, host, path: url.pathname, query: url.search, status, ...guests, ...more };
    appendFileSync(LOG, `${JSON.stringify(entry)}\n`);
    json(res, status, body);
  };
  if (route === "oauth2.googleapis.com POST /token") {
    const form = new URLSearchParams(raw);
    const answer = token(form);
    return done(answer ? 200 : 400, answer ?? { error: "invalid_grant" }, { grant: form.get("grant_type") });
  }
  if (route === "oauth2.googleapis.com POST /revoke") {
    access.clear();
    refresh.clear();
    return done(200, {});
  }
  if (!((access.get(String(req.headers.authorization).replace(/^Bearer /, "")) ?? 0) > Date.now())) return done(401, { error: {} });
  const answer = API[route] === EVENT ? { ...EVENT, etag: state.etag } : API[route];
  return answer ? done(200, answer) : done(404, { error: { message: "no such route" } });
}

https.createServer({ key: readFileSync(`${TLS}/key.pem`), cert: readFileSync(`${TLS}/cert.pem`) }, serve).listen(443, "0.0.0.0");

http
  .createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { browse: address, read, reset, ...change } = JSON.parse(raw || "{}");
    if (address) return json(res, 200, { location: browse(address) });
    if (read) return json(res, 200, secrets);
    Object.assign(state, reset ? defaults : change);
    json(res, 200, state);
  })
  .listen(CONTROL);
