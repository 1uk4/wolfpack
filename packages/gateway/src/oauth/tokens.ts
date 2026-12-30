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
  if (status !== 200 || !answer) {
    const code = knownCode(answer?.error);
    if (code === "invalid_grant") throw new GatewayError(deadGrant[0], deadGrant[1], true);
    throw unusable(`the sign-in server refused the token request (${code ?? `HTTP ${status}`})`, true);
  }
  return tokensIn(answer);
}

const ACCESS_TOKEN = /^[\x21-\x7e]+$/;
const LONGEST_LIFE_S = 1e9;

function tokensIn(answer: Record<string, unknown>): TokenSet {
  const { token_type: type, access_token: access, refresh_token: refresh, expires_in: expires, scope } = answer;
  const invalid = () => unusable("the sign-in server's token answer cannot be used", true);
  if (typeof type !== "string" || type.toLowerCase() !== "bearer") throw invalid();
  if (typeof access !== "string" || !ACCESS_TOKEN.test(access)) throw invalid();
  if (refresh !== undefined && (typeof refresh !== "string" || !refresh)) throw invalid();
  if (expires !== undefined && !(typeof expires === "number" && expires > 0 && expires <= LONGEST_LIFE_S)) throw invalid();
  if (scope !== undefined && typeof scope !== "string") throw invalid();
  return {
    accessToken: access,
    ...(refresh === undefined ? {} : { refreshToken: refresh }),
    ...(expires === undefined ? {} : { expiresAtMs: Date.now() + expires * 1000 }),
    ...(scope === undefined ? {} : { scopes: scope.split(" ").filter(Boolean) }),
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
