import { afterEach, describe, expect, it } from "vitest";
import { fakeNetwork } from "../__fixtures__/connect.js";
import { fakeAuth, type FakeAuthOptions } from "../__fixtures__/fake-auth.js";
import { finishSignInOn, startSignInOn, type SignInOptions } from "./sign-in.js";
import { refreshTokensOn, revokeTokenOn } from "./tokens.js";

let fake: Awaited<ReturnType<typeof fakeAuth>> | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

const network = fakeNetwork();
const limits = { timeoutMs: 3000 };
const REDIRECT = "http://127.0.0.1:47814/";

async function serve(options: FakeAuthOptions = {}) {
  fake = await fakeAuth(options);
  return fake;
}
const forService = (f: { url: string; origin: string }) => ({ service: { url: f.url, approvedPrivateOrigin: f.origin }, ...limits });
const start = (options: SignInOptions) => startSignInOn(network, options);
const finish = (attempt: Parameters<typeof finishSignInOn>[1], pasted: string) => finishSignInOn(network, attempt, pasted, limits);

describe("browser sign-in", () => {
  it("discovers, registers, connects with PKCE, renews and revokes", async () => {
    const f = await serve();
    const { authorizeUrl, attempt } = await start(forService(f));
    const asked = new URL(authorizeUrl);
    expect(`${asked.origin}${asked.pathname}`).toBe(`${f.origin}/authorize`);
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({
      response_type: "code",
      client_id: "registered-client",
      redirect_uri: REDIRECT,
      scope: "read write",
      code_challenge_method: "S256",
      resource: f.url,
    });
    expect(JSON.parse(f.asked("/register")[0]?.body ?? "")).toMatchObject({ redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" });

    const kept = JSON.parse(JSON.stringify(attempt)) as typeof attempt;
    expect(kept).toEqual(attempt);
    const before = Date.now();
    const { tokens, session } = await finish(kept, f.authorize(authorizeUrl));
    expect(tokens).toMatchObject({ accessToken: "access-secret", refreshToken: "refresh-secret", scopes: ["read", "write"] });
    expect(tokens.expiresAtMs).toBeGreaterThanOrEqual(before + 3_600_000);
    expect(f.asked("/token")).toHaveLength(1);
    expect(Object.fromEntries(new URLSearchParams(f.asked("/token")[0]?.body))).toMatchObject({
      grant_type: "authorization_code",
      client_id: "registered-client",
      redirect_uri: REDIRECT,
      resource: f.url,
    });

    await refreshTokensOn(network, session, "refresh-secret", limits);
    expect(Object.fromEntries(new URLSearchParams(f.asked("/token")[1]?.body))).toMatchObject({
      grant_type: "refresh_token",
      refresh_token: "refresh-secret",
      client_id: "registered-client",
      resource: f.url,
    });
    expect(await revokeTokenOn(network, session, "refresh-secret", "refresh_token", limits)).toBe(true);
    expect(new URLSearchParams(f.asked("/revoke")[0]?.body).get("token")).toBe("refresh-secret");
  });

  it("uses a pre-made client with its secret and the well-known address", async () => {
    const f = await serve({ challenge: false });
    const { authorizeUrl, attempt } = await start({ ...forService(f), client: { id: "my id", secret: "client-secret" } });
    expect(new URL(authorizeUrl).searchParams.get("scope")).toBe("read");
    await finish(attempt, f.authorize(authorizeUrl));
    expect(f.asked("/register")).toHaveLength(0);
    const [token] = f.asked("/token");
    expect(token?.headers.authorization).toBe(`Basic ${Buffer.from("my+id:client-secret").toString("base64")}`);
    expect(token?.body).not.toContain("client-secret");
  });

  it("uses a pre-made provider without discovery, and its extras override nothing", async () => {
    const f = await serve();
    const { authorizeUrl, attempt } = await start({
      provider: {
        issuer: f.origin,
        authorizationEndpoint: `${f.origin}/authorize`,
        tokenEndpoint: `${f.origin}/token`,
        client: { id: "made", secret: "client-secret" },
        tokenAuthMethod: "client_secret_post",
        scopes: ["mail"],
        extraParams: { access_type: "offline", state: "mine", redirect_uri: "https://evil.test/", resource: "x", code_challenge_method: "plain" },
      },
      approvedPrivateOrigin: f.origin,
      ...limits,
    });
    const asked = new URL(authorizeUrl).searchParams;
    expect([asked.get("access_type"), asked.get("redirect_uri"), asked.get("resource"), asked.get("code_challenge_method")]).toEqual([
      "offline",
      REDIRECT,
      null,
      "S256",
    ]);
    expect(asked.get("state")).not.toBe("mine");
    await finish(attempt, f.authorize(authorizeUrl));
    expect(f.seen.map((s) => s.path)).toEqual(["/token"]);
    expect(new URLSearchParams(f.seen[0]?.body).get("client_secret")).toBe("client-secret");
  });
});

const SECRETS = /secret|server-words/;

async function failure(promise: Promise<unknown>, ...more: string[]) {
  const error = await promise.then(
    () => expect.unreachable("it succeeded"),
    (e: Error & { kind: string; sent: boolean }) => e,
  );
  const shown = `${error.message} ${error.stack} ${JSON.stringify(error)} ${String(error.cause)}`;
  expect(shown).not.toMatch(SECRETS);
  for (const value of more) expect(shown).not.toContain(value);
  return { kind: error.kind, message: error.message, sent: error.sent };
}

async function refusedStart(options: FakeAuthOptions) {
  const f = await serve(options);
  const found = await failure(start(forService(f)));
  await f.close();
  fake = undefined;
  return { ...found, registered: f.asked("/register").length };
}

describe("discovery refuses", () => {
  it.each([
    ["another issuer", { server: { issuer: "https://other.test" } }],
    ["metadata for another resource", { resource: { resource: "https://other.test/mcp" } }],
    ["a server without S256", { server: { code_challenge_methods_supported: ["plain"] } }],
    ["a plain http authorise address elsewhere", { server: { authorization_endpoint: "http://other.test/authorize" } }],
    ["a script as authorise address", { server: { authorization_endpoint: "javascript:alert(1)" } }],
    ["an authorise address with credentials", { server: { authorization_endpoint: "https://user@other.test/authorize" } }],
    ["an authorise address with a fragment", { server: { authorization_endpoint: "https://other.test/authorize#" } }],
  ])("%s, before registering", async (_, options) => {
    expect(await refusedStart(options)).toMatchObject({ kind: "server_error", registered: 0 });
  });

  it("an authorisation server on a private network that is not the service's", async () => {
    const found = await refusedStart({ resource: { authorization_servers: ["https://auth.test"] } });
    expect(found).toMatchObject({ kind: "refused_address", registered: 0 });
  });

  it("to go on with a server that offers no registration", async () => {
    expect(await refusedStart({ server: { registration_endpoint: undefined } })).toMatchObject({
      kind: "no_registration",
      message: "This service does not let wolfpack register itself.",
    });
  });
});

async function started(options: FakeAuthOptions = {}) {
  const f = await serve(options);
  const { authorizeUrl, attempt } = await start(forService(f));
  const pasted = (extra?: Record<string, string>) => f.authorize(authorizeUrl, extra);
  const refused = (address: string) => failure(finish(attempt, address), attempt.state, attempt.verifier);
  return { f, attempt, pasted, refused };
}

describe("finishing refuses", () => {
  it("a pasted address that does not answer this attempt, before any token request", async () => {
    const { f, pasted, refused } = await started();
    const edited = (change: (url: URL) => void) => {
      const url = new URL(pasted());
      change(url);
      return url.href;
    };
    const cases: [string, string][] = [
      ["wrong_address", edited((u) => (u.port = "47815"))],
      ["wrong_address", edited((u) => (u.hostname = "localhost"))],
      ["wrong_address", edited((u) => (u.pathname = "/callback"))],
      ["wrong_address", "code-secret"],
      ["wrong_address", edited((u) => u.searchParams.append("code", "code-secret-2"))],
      ["wrong_address", edited((u) => u.searchParams.append("state", u.searchParams.get("state") ?? ""))],
      ["stale_sign_in", pasted({ state: "other" })],
      ["stale_sign_in", edited((u) => u.searchParams.delete("state"))],
      ["stale_sign_in", pasted({ state: "other", error: "access_denied" })],
      ["wrong_address", pasted({ iss: "https://other.test" })],
      ["wrong_address", edited((u) => u.searchParams.delete("iss"))],
      ["wrong_address", edited((u) => u.searchParams.delete("code"))],
      ["sign_in_refused", pasted({ error: "access_denied", error_description: "server-words" })],
      ["server_error", pasted({ error: "server-words" })],
    ];
    for (const [kind, address] of cases) expect([address, (await refused(address)).kind]).toEqual([address, kind]);
    expect(f.asked("/token")).toHaveLength(0);
  });

  it.each([
    ["wrong_permissions", { scope: "read" }],
    ["server_error", { token_type: "mac" }],
    ["server_error", { access_token: "" }],
    ["server_error", { access_token: "secret\r\nX: 1" }],
    ["server_error", { expires_in: -1 }],
    ["server_error", { refresh_token: 7 }],
  ])("with %s a token answer of %j", async (kind, granted) => {
    const { pasted, refused } = await started({ granted });
    expect(await refused(pasted())).toMatchObject({ kind, sent: true });
  });

  it.each([
    ["stale_sign_in", 400, "invalid_grant", "used or has expired"],
    ["server_error", 400, "invalid_client", "invalid_client"],
    ["server_error", 500, "server-words", "HTTP 500"],
  ])("with %s when the exchange gets %i %s, and sends it once", async (kind, status, error, message) => {
    const { f, pasted, refused } = await started({
      token: (form, res) => void res.writeHead(status).end(JSON.stringify({ error, error_description: `server-words ${form}` })),
    });
    const found = await refused(pasted());
    expect(found).toMatchObject({ kind, sent: true });
    expect(found.message).toContain(message);
    expect(f.asked("/token")).toHaveLength(1);
  });
});

describe("renewal", () => {
  it("needs a new sign-in only on invalid_grant, not on other answers or a lost connection", async () => {
    let answer: [number, string] | undefined = [400, "invalid_grant"];
    const f = await serve({
      token: (_, res) => (answer ? void res.writeHead(answer[0]).end(JSON.stringify({ error: answer[1] })) : void res.socket?.destroy()),
    });
    const session = { issuer: f.origin, tokenEndpoint: `${f.origin}/token`, client: { id: "c", authMethod: "none" as const }, approvedPrivateOrigin: f.origin };
    const renew = async () => (await failure(refreshTokensOn(network, session, "refresh-secret", limits))).kind;
    expect(await renew()).toBe("needs_sign_in");
    answer = [400, "invalid_client"];
    expect(await renew()).toBe("server_error");
    answer = [503, "invalid_grant_not"];
    expect(await renew()).toBe("server_error");
    answer = undefined;
    expect(await renew()).toBe("unreachable");
  });

  it("keeps the refresh token when the server sends no new one", async () => {
    const f = await serve({ token: (_, res) => void res.end(JSON.stringify({ token_type: "bearer", access_token: "next" })) });
    const session = { issuer: f.origin, tokenEndpoint: `${f.origin}/token`, client: { id: "c", authMethod: "none" as const }, approvedPrivateOrigin: f.origin };
    expect(await refreshTokensOn(network, session, "kept", limits)).toEqual({ accessToken: "next", refreshToken: "kept" });
  });
});
