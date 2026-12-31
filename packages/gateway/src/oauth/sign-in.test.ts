import { afterEach, describe, expect, it } from "vitest";
import { fakeNetwork } from "../__fixtures__/connect.js";
import { fakeAuth, type FakeAuthOptions } from "../__fixtures__/fake-auth.js";
import { finishSignInOn, startSignInOn, type Provider, type SignInOptions } from "./sign-in.js";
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
type FinishOptions = Parameters<typeof finishSignInOn>[3];
const finish = (attempt: Parameters<typeof finishSignInOn>[1], pasted: string, more: Partial<FinishOptions> = {}) =>
  finishSignInOn(network, attempt, pasted, { ...limits, ...more });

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
    const { authorizeUrl, attempt } = await start({ ...forService(f), client: { id: "my id", secret: "client-secret", issuer: f.origin } });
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
    (e: Error & { kind: string; sent: boolean; permissions?: unknown }) => e,
  );
  const shown = `${error.message} ${error.stack} ${JSON.stringify(error)} ${String(error.cause)}`;
  expect(shown).not.toMatch(SECRETS);
  for (const value of more) expect(shown).not.toContain(value);
  return { kind: error.kind, message: error.message, sent: error.sent, permissions: error.permissions };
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

  it("a service on a private network, as one the owner can approve", async () => {
    const f = await serve();
    const found = await failure(start({ service: { url: f.url.replace("http:", "https:") }, ...limits }));
    expect(found).toMatchObject({ kind: "private_network", sent: false });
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
  ])("with %s a token answer of %j", async (kind, granted) => {
    const { pasted, refused } = await started({ granted });
    expect(await refused(pasted())).toMatchObject({ kind, sent: true });
  });

  it.each([
    ["stale_sign_in", 400, "invalid_grant", "used or has expired"],
    ["server_error", 400, "invalid_client", "invalid_client"],
    ["server_error", 500, "server-words", "HTTP 500"],
    ["server_error", 503, "temporarily_unavailable", "HTTP 503"],
    ["server_error", 200, "not-json", "token answer cannot be used"],
  ])("with %s when the exchange gets %i %s, and sends it once", async (kind, status, error, message) => {
    const { f, pasted, refused } = await started({
      token: (form, res) => void res.writeHead(status).end(status === 200 ? error : JSON.stringify({ error, error_description: `server-words ${form}` })),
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

const tokensFrom = async (options: FakeAuthOptions, client?: { id: string; secret?: string }) => {
  const f = await serve(options);
  const { authorizeUrl, attempt } = await start({ ...forService(f), ...(client ? { client: { ...client, issuer: f.origin } } : {}) });
  const { tokens } = await finish(attempt, f.authorize(authorizeUrl));
  return { f, tokens, asked: new URL(authorizeUrl).searchParams };
};

const providerAt = (f: { origin: string }, extra: Partial<Provider> = {}) => ({
  provider: {
    issuer: f.origin,
    authorizationEndpoint: `${f.origin}/authorize`,
    tokenEndpoint: `${f.origin}/token`,
    client: { id: "made" },
    scopes: ["mail", "calendar"],
    ...extra,
  },
  approvedPrivateOrigin: f.origin,
  ...limits,
});

describe("a pre-made client", () => {
  it("is used only with the sign-in server it was made for", async () => {
    const f = await serve();
    const client = { id: "made", secret: "client-secret", issuer: "https://accounts.example" };
    expect(await failure(start({ ...forService(f), client }))).toMatchObject({ kind: "server_error", sent: false });
    expect(f.asked("/token")).toHaveLength(0);
  });

  it("shows the sign-in server and where the code will be sent", async () => {
    const f = await serve();
    expect(await start(forService(f))).toMatchObject({ issuer: f.origin, tokenOrigin: f.origin });
  });
});

describe("permissions", () => {
  it("are what was granted when the service only lists what it supports", async () => {
    const { tokens } = await tokensFrom({ challenge: false, resource: { scopes_supported: ["read", "admin"] }, granted: { scope: "read" } });
    expect(tokens.scopes).toEqual(["read"]);
  });

  it("must all be granted to a provider", async () => {
    const f = await serve({ granted: { scope: "mail" } });
    const { authorizeUrl, attempt } = await start(providerAt(f));
    expect((await failure(finish(attempt, f.authorize(authorizeUrl)))).kind).toBe("wrong_permissions");
  });

  it.each([false, "read offline_access"])("ask for offline_access where listed, without needing it (challenge %s)", async (challenge) => {
    const { f, tokens, asked } = await tokensFrom({ challenge, server: { scopes_supported: ["offline_access"] }, granted: { scope: "read" } });
    expect(asked.get("scope")).toBe("read offline_access");
    expect(JSON.parse(f.asked("/register")[0]?.body ?? "").scope).toBe("read offline_access");
    expect(tokens.scopes).toEqual(["read"]);
  });

  it("leave offline_access out when nothing else is asked, so the server's default applies", async () => {
    const { asked } = await tokensFrom({ challenge: false, resource: { scopes_supported: [] }, server: { scopes_supported: ["offline_access"] } });
    expect(asked.get("scope")).toBeNull();
  });
});

describe("granted permissions", () => {
  const answered = async (granted: Record<string, unknown>, more: Partial<FinishOptions> = {}) => {
    const f = await serve({ granted });
    const { authorizeUrl, attempt } = await start(forService(f));
    const done = finish(attempt, f.authorize(authorizeUrl), more);
    return { f, done };
  };
  const revoked = (f: Awaited<ReturnType<typeof serve>>) => f.asked("/revoke").map((r) => new URLSearchParams(r.body).get("token"));

  it.each([
    ["none", {}, undefined, ["read", "write"]],
    ["a longer list", { scope: "read write admin" }, ["read", "write", "admin"], ["read", "write", "admin"]],
  ])("are returned as the service sent them: %s", async (_, granted, sent, scopes) => {
    const seen: unknown[] = [];
    const { f, done } = await answered(granted, { check: (list) => seen.push(list) > 0 });
    const { grantedScopes, tokens } = await done;
    expect([grantedScopes, tokens.scopes, seen]).toEqual([sent, scopes, [sent]]);
    expect(revoked(f)).toEqual([]);
  });

  it("that fall short are named in the error", async () => {
    const { f, done } = await answered({ scope: "read access-secret YWNjZXNzLXNlY3JldA== access%2Dsecret" });
    const found = await failure(done);
    expect(found).toMatchObject({ kind: "wrong_permissions", permissions: { requested: ["read", "write"], granted: ["read"] } });
    expect(JSON.stringify(found)).not.toContain("secret");
    expect(revoked(f)).toEqual([]);
  });

  it.each([
    ["says no", () => false],
    [
      "throws",
      () => {
        throw new Error("caller's words");
      },
    ],
  ])("refuse the sign-in when the caller's check %s, and end the access only if asked", async (_, check) => {
    for (const revokeRefused of [false, true]) {
      const { f, done } = await answered({}, { check, revokeRefused });
      expect(await failure(done)).toMatchObject({ kind: "wrong_permissions", permissions: { requested: ["read", "write"], granted: undefined } });
      expect(revoked(f).sort()).toEqual(revokeRefused ? ["access-secret", "refresh-secret"] : []);
      await f.close();
    }
  });
});

describe("registration", () => {
  it.each([408, 429, 503])("answering %i is temporary", async (status) => {
    expect(await refusedStart({ register: [status] })).toMatchObject({ kind: "server_error" });
  });

  it("refused with another 4xx means the service does not allow it", async () => {
    expect(await refusedStart({ register: [403] })).toMatchObject({ kind: "no_registration" });
  });

  it("that hands out a secret has it used", async () => {
    const { f } = await tokensFrom({ register: [201, { client_secret: "client-secret", token_endpoint_auth_method: "client_secret_post" }] });
    expect(new URLSearchParams(f.asked("/token")[0]?.body).get("client_secret")).toBe("client-secret");
  });
});

describe("a token answer", () => {
  it("may give its lifetime as digits", async () => {
    const before = Date.now();
    const { tokens } = await tokensFrom({ granted: { expires_in: "3600" } });
    expect(tokens.expiresAtMs).toBeGreaterThanOrEqual(before + 3_600_000);
  });

  it.each([null, -1, "soon", 7.5e12])("with an unusable optional field (%j) keeps the good access token", async (value) => {
    const granted = { expires_in: value, refresh_token: value === -1 ? 7 : null, scope: value === null ? null : ["read", "write"] };
    const { tokens } = await tokensFrom({ granted });
    expect(tokens).toEqual({ accessToken: "access-secret", scopes: ["read", "write"] });
  });

  it.each([[["read"]], [7], [{}]])("with a scope that does not show every required one (%j) is refused", async (scope) => {
    await expect(tokensFrom({ granted: { scope } })).rejects.toMatchObject({ kind: "wrong_permissions" });
  });
});

describe("discovery", () => {
  it("tries the next well-known address after an answer that is not a document", async () => {
    const f = await serve({ page: "/.well-known/oauth-authorization-server" });
    const openid = await start(forService(f)).then(
      () => "found",
      (e: Error) => e.message,
    );
    expect(openid).toBe("the sign-in details could not be read");
    expect(f.asked("/.well-known/openid-configuration")).toHaveLength(1);
  });

  it("refuses another tenant's resource on the same host", async () => {
    expect(await refusedStart({ resource: (origin) => ({ resource: `${origin}/other/mcp` }) })).toMatchObject({ kind: "server_error", registered: 0 });
  });

  it.each([
    "https://127.0.0.1/a",
    "https://2130706433/a",
    "https://10.1.2.3/a",
    "https://[::1]/a",
    "https://[fd00::1]/a",
    "https://localhost./a",
    "https://app.localhost/a",
  ])("refuses the authorise address %s", async (authorizationEndpoint) => {
    expect(await refusedStart({ server: { authorization_endpoint: authorizationEndpoint } })).toMatchObject({ kind: "refused_address", registered: 0 });
    const f = await serve();
    expect((await failure(start(providerAt(f, { authorizationEndpoint })))).kind).toBe("refused_address");
  });

  it("takes an answer without iss when it is not advertised, but not a wrong one", async () => {
    const f = await serve({ server: { authorization_response_iss_parameter_supported: false } });
    const { authorizeUrl, attempt } = await start(forService(f));
    expect((await failure(finish(attempt, f.authorize(authorizeUrl, { iss: "https://other.test" })))).kind).toBe("wrong_address");
    const back = new URL(f.authorize(authorizeUrl));
    back.searchParams.delete("iss");
    await expect(finish(attempt, back.href)).resolves.toBeDefined();
  });

  it("refuses a provider whose token endpoint is on a private network that was not approved", async () => {
    const f = await serve();
    const { approvedPrivateOrigin: _, ...options } = providerAt(f, {
      issuer: "https://id.test",
      authorizationEndpoint: "https://id.test/authorize",
      tokenEndpoint: "https://id.test/token",
    });
    const { authorizeUrl, attempt } = await start(options);
    const found = await failure(finish(attempt, f.authorize(authorizeUrl, { iss: "https://id.test" })));
    expect(found.kind).toBe("refused_address");
  });
});

describe("a renewal", () => {
  it("returns the rotated refresh token", async () => {
    const f = await serve({ granted: { refresh_token: "rotated" } });
    const session = { issuer: f.origin, tokenEndpoint: `${f.origin}/token`, client: { id: "c", authMethod: "none" as const }, approvedPrivateOrigin: f.origin };
    expect((await refreshTokensOn(network, session, "old", limits)).refreshToken).toBe("rotated");
  });
});
