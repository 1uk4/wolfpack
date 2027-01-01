import { GatewayError } from "../errors.js";
import type { Network } from "../network.js";
import { ask, knownCode, objectIn, unusable } from "./http.js";
import type { Limits, OAuthClient, OAuthSession, TokenSet } from "./types.js";

const formEncoded = (value: string) => new URLSearchParams({ "": value }).toString().slice(1);

function post(network: Network, session: OAuthSession, url: string, fields: Record<string, string>, limits: Limits) {
  const { id, secret, authMethod }: OAuthClient = session.client;
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
  const form = new URLSearchParams(fields);
  if (authMethod === "client_secret_basic")
    headers.authorization = `Basic ${Buffer.from(`${formEncoded(id)}:${formEncoded(secret ?? "")}`).toString("base64")}`;
  else form.set("client_id", id);
  if (authMethod === "client_secret_post") form.set("client_secret", secret ?? "");
  return ask({ network, approvedPrivateOrigin: session.approvedPrivateOrigin, ...limits }, { method: "POST", url, headers, body: form.toString() });
}

export async function requestTokens(
  network: Network,
  session: OAuthSession,
  fields: Record<string, string>,
  deadGrant: ["stale_sign_in" | "needs_sign_in", string],
  limits: Limits,
): Promise<TokenSet> {
  const resource: Record<string, string> = session.resource === undefined ? {} : { resource: session.resource };
  const { status, body } = await post(network, session, session.tokenEndpoint, { ...fields, ...resource }, limits);
  const answer = objectIn(body);
  if (status !== 200) {
    const code = knownCode(answer?.error);
    if (code === "invalid_grant") throw new GatewayError(deadGrant[0], deadGrant[1], true);
    throw unusable(`the sign-in server refused the token request (${status < 500 && code ? code : `HTTP ${status}`})`, true);
  }
  return tokensIn(answer ?? {});
}

const ACCESS_TOKEN = /^[\x21-\x7e]+$/;
const LONGEST_LIFE_S = 1e9;

/** Unusable counts as nothing granted, so that it never passes for the permissions asked for. */
function scopesIn(scope: unknown): string[] {
  if (typeof scope === "string") return scope.split(" ").filter(Boolean);
  return Array.isArray(scope) ? scope.filter((s) => typeof s === "string") : [];
}

function tokensIn(answer: Record<string, unknown>): TokenSet {
  const { token_type: type, access_token: access, refresh_token: refresh, expires_in: expires, scope } = answer;
  const invalid = () => unusable("the sign-in server's token answer cannot be used", true);
  if (typeof type !== "string" || type.toLowerCase() !== "bearer") throw invalid();
  if (typeof access !== "string" || !ACCESS_TOKEN.test(access)) throw invalid();
  // An unusable optional field is left out: refusing the answer would lose a rotated refresh token.
  const life = typeof expires === "string" && /^\d+$/.test(expires) ? Number(expires) : expires;
  return {
    accessToken: access,
    ...(typeof refresh === "string" && refresh ? { refreshToken: refresh } : {}),
    ...(typeof life === "number" && life > 0 && life <= LONGEST_LIFE_S ? { expiresAtMs: Date.now() + life * 1000 } : {}),
    ...(scope === undefined || scope === null ? {} : { scopes: scopesIn(scope) }),
  };
}

export async function refreshTokensOn(network: Network, session: OAuthSession, refreshToken: string, limits: Limits): Promise<TokenSet> {
  const tokens = await requestTokens(
    network,
    session,
    { grant_type: "refresh_token", refresh_token: refreshToken },
    ["needs_sign_in", "the sign-in is no longer accepted"],
    limits,
  );
  return { refreshToken, ...tokens };
}

export async function revokeTokenOn(
  network: Network,
  session: OAuthSession,
  token: string,
  hint: "access_token" | "refresh_token",
  limits: Limits,
): Promise<boolean> {
  if (session.revocationEndpoint === undefined) return false;
  const { status, body } = await post(network, session, session.revocationEndpoint, { token, token_type_hint: hint }, limits);
  if (status !== 200) throw unusable(`the sign-in server did not revoke the token (${knownCode(objectIn(body)?.error) ?? `HTTP ${status}`})`, true);
  return true;
}
