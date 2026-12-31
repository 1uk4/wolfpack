import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { GatewayError } from "../errors.js";
import type { Network } from "../network.js";
import { redactor } from "../redact.js";
import { discover } from "./discovery.js";
import { ask, browserAddress, knownCode, objectIn, safeAddress, unusable, type Ask } from "./http.js";
import { requestTokens, revokeTokenOn } from "./tokens.js";
import { REDIRECT_URI, type Limits, type OAuthClient, type OAuthSession, type SignInAttempt, type TokenAuthMethod, type TokenSet } from "./types.js";

export interface PremadeClient {
  /** The sign-in server the client was made at; its secret goes nowhere else. */
  issuer: string;
  id: string;
  secret?: string | undefined;
}

export interface Provider {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  client: Omit<PremadeClient, "issuer">;
  tokenAuthMethod?: TokenAuthMethod;
  scopes: readonly string[];
  extraParams?: Readonly<Record<string, string>>;
  resource?: string;
  issRequired?: boolean;
}

export type SignInOptions = Limits &
  (
    | { service: { url: string; approvedPrivateOrigin?: string | undefined }; client?: PremadeClient | undefined }
    | { provider: Provider; approvedPrivateOrigin?: string | undefined }
  );

export interface SignInStart {
  authorizeUrl: string;
  /** Both are for showing to the owner: who signs them in, and who receives the code. */
  issuer: string;
  tokenOrigin: string;
  attempt: SignInAttempt;
}

const SET_HERE = ["response_type", "client_id", "redirect_uri", "scope", "state", "code_challenge", "code_challenge_method", "resource"];
const NEVER = ["request", "request_uri", "response_mode"];

const random = () => randomBytes(32).toString("base64url");

function premade({ id, secret }: Provider["client"], method: TokenAuthMethod): OAuthClient {
  return secret === undefined ? { id, authMethod: "none" } : { id, secret, authMethod: method };
}

async function register(io: Ask, endpoint: string | undefined, scopes: string[]): Promise<OAuthClient> {
  const refused = () => new GatewayError("no_registration", "This service does not let wolfpack register itself.");
  if (endpoint === undefined) throw refused();
  const { status, body } = await ask(io, {
    method: "POST",
    url: endpoint,
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: "wolfpack",
      application_type: "native",
      redirect_uris: [REDIRECT_URI],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      ...(scopes.length ? { scope: scopes.join(" ") } : {}),
    }),
  });
  if (status === 408 || status === 429 || status >= 500) throw unusable("the sign-in server cannot register wolfpack right now; try again", true);
  if (status >= 400) throw refused();
  const answer = status === 200 || status === 201 ? objectIn(body) : undefined;
  const { client_id: id, client_secret: secret, token_endpoint_auth_method: method } = answer ?? {};
  if (typeof id !== "string" || !id) throw unusable("the registration could not be completed", true);
  if (typeof secret !== "string" || method === "none") return { id, authMethod: "none" };
  if (method === undefined || method === "client_secret_basic") return { id, secret, authMethod: "client_secret_basic" };
  if (method === "client_secret_post") return { id, secret, authMethod: method };
  throw unusable("the registration asks for a kind of client authentication wolfpack does not have", true);
}

interface Prepared {
  authorizationEndpoint: string;
  scopes: string[];
  required: string[];
  issRequired: boolean;
  extraParams?: Readonly<Record<string, string>> | undefined;
  session: OAuthSession;
}

async function prepare(network: Network, options: SignInOptions): Promise<Prepared> {
  const { timeoutMs, signal } = options;
  if ("provider" in options) {
    const { issuer, authorizationEndpoint, tokenEndpoint, revocationEndpoint, client, tokenAuthMethod, scopes, extraParams, resource, issRequired } =
      options.provider;
    const { approvedPrivateOrigin } = options;
    browserAddress(authorizationEndpoint, approvedPrivateOrigin);
    for (const address of [issuer, tokenEndpoint, revocationEndpoint]) if (address !== undefined) safeAddress(address, approvedPrivateOrigin);
    return {
      authorizationEndpoint,
      scopes: [...scopes],
      required: [...scopes],
      issRequired: issRequired ?? false,
      extraParams,
      session: {
        issuer,
        tokenEndpoint,
        ...(revocationEndpoint === undefined ? {} : { revocationEndpoint }),
        client: premade(client, tokenAuthMethod ?? "client_secret_basic"),
        ...(resource === undefined ? {} : { resource }),
        ...(approvedPrivateOrigin === undefined ? {} : { approvedPrivateOrigin }),
      },
    };
  }
  const { url, approvedPrivateOrigin } = options.service;
  const io: Ask = { network, approvedPrivateOrigin, serviceOrigin: new URL(url).origin, timeoutMs, signal };
  const found = await discover(io, url);
  if (options.client && options.client.issuer !== found.issuer) throw unusable("the service's sign-in server is not the one this client was made for");
  const basic = found.tokenAuthMethods.length === 0 || found.tokenAuthMethods.includes("client_secret_basic");
  const client = options.client
    ? premade(options.client, basic ? "client_secret_basic" : "client_secret_post")
    : await register(io, found.registrationEndpoint, found.scopes);
  return {
    authorizationEndpoint: found.authorizationEndpoint,
    scopes: found.scopes,
    required: found.required,
    issRequired: found.issRequired,
    session: {
      issuer: found.issuer,
      tokenEndpoint: found.tokenEndpoint,
      ...(found.revocationEndpoint === undefined ? {} : { revocationEndpoint: found.revocationEndpoint }),
      client,
      resource: found.resource,
      ...(approvedPrivateOrigin === undefined ? {} : { approvedPrivateOrigin }),
    },
  };
}

export async function startSignInOn(network: Network, options: SignInOptions): Promise<SignInStart> {
  const { authorizationEndpoint, scopes, required, issRequired, extraParams, session } = await prepare(network, options);
  const attempt: SignInAttempt = { state: random(), verifier: random(), scopes, required, issRequired, session };
  const url = new URL(authorizationEndpoint);
  for (const name of [...SET_HERE, ...NEVER]) url.searchParams.delete(name);
  for (const [name, value] of Object.entries(extraParams ?? {})) if (!SET_HERE.includes(name) && !NEVER.includes(name)) url.searchParams.set(name, value);
  const set = {
    response_type: "code",
    client_id: session.client.id,
    redirect_uri: REDIRECT_URI,
    ...(scopes.length ? { scope: scopes.join(" ") } : {}),
    state: attempt.state,
    code_challenge: createHash("sha256").update(attempt.verifier).digest("base64url"),
    code_challenge_method: "S256",
    ...(session.resource === undefined ? {} : { resource: session.resource }),
  };
  for (const [name, value] of Object.entries(set)) url.searchParams.set(name, value);
  return { authorizeUrl: url.href, issuer: session.issuer, tokenOrigin: new URL(session.tokenEndpoint).origin, attempt };
}

const digest = (value: string) => createHash("sha256").update(value).digest();

function codeIn(attempt: SignInAttempt, pasted: string): string {
  const wrong = () => new GatewayError("wrong_address", "that is not the address the sign-in ended on");
  const redirect = new URL(REDIRECT_URI);
  if (!URL.canParse(pasted)) throw wrong();
  const url = new URL(pasted);
  if (url.origin !== redirect.origin || url.pathname !== redirect.pathname || url.username || url.password) throw wrong();
  const back = url.searchParams;
  if (new Set(back.keys()).size !== [...back.keys()].length) throw wrong();
  if (!timingSafeEqual(digest(back.get("state") ?? ""), digest(attempt.state))) throw new GatewayError("stale_sign_in", "that address is from another sign-in");
  const iss = back.get("iss");
  if (iss === null ? attempt.issRequired : iss !== attempt.session.issuer) throw wrong();
  const error = back.get("error");
  if (error === "access_denied") throw new GatewayError("sign_in_refused", "the sign-in was refused");
  if (error !== null) throw unusable(`the sign-in failed (${knownCode(error) ?? "unknown error"})`);
  const code = back.get("code");
  if (!code) throw wrong();
  return code;
}

export interface FinishOptions extends Limits {
  /** Gets the permissions as the service sent them. Anything but true refuses the sign-in. */
  check?: ((granted: string[] | undefined) => boolean) | undefined;
  /** Ends the access of a refused sign-in. Leave it off when an older sign-in exists: some services would end that one too. */
  revokeRefused?: boolean | undefined;
}

export interface SignedIn {
  tokens: TokenSet;
  session: OAuthSession;
  /** Undefined when the service sent no list; `tokens.scopes` is then what was asked for. */
  grantedScopes: string[] | undefined;
}

function passes(check: FinishOptions["check"], granted: string[] | undefined): boolean {
  try {
    return check === undefined || check(granted && [...granted]) === true;
  } catch {
    return false;
  }
}

export async function finishSignInOn(
  network: Network,
  attempt: SignInAttempt,
  pasted: string,
  { check, revokeRefused, ...limits }: FinishOptions,
): Promise<SignedIn> {
  const code = codeIn(attempt, pasted);
  const tokens = await requestTokens(
    network,
    attempt.session,
    { grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI, code_verifier: attempt.verifier },
    ["stale_sign_in", "the sign-in code is used or has expired"],
    limits,
  );
  const { session, required } = attempt;
  const { accessToken, refreshToken, scopes: grantedScopes } = tokens;
  const scopes = grantedScopes ?? attempt.scopes;
  if (required.every((scope) => scopes.includes(scope)) && passes(check, grantedScopes)) return { tokens: { ...tokens, scopes }, session, grantedScopes };
  if (revokeRefused)
    await Promise.allSettled([
      ...(refreshToken === undefined ? [] : [revokeTokenOn(network, session, refreshToken, "refresh_token", limits)]),
      revokeTokenOn(network, session, accessToken, "access_token", limits),
    ]);
  const secrets = [accessToken, ...(refreshToken === undefined ? [] : [refreshToken])];
  const hidden = secrets.map(redactor);
  const granted = grantedScopes?.filter((scope) => hidden.every(({ text }) => text(scope) === scope));
  throw new GatewayError("wrong_permissions", "the sign-in did not give every permission asked for", true, { requested: [...required], granted });
}
