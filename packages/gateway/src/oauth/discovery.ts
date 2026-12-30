import { GatewayError } from "../errors.js";
import { ask, objectIn, safeAddress, strings, unusable, type Ask } from "./http.js";

export interface Discovered {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  revocationEndpoint?: string;
  tokenAuthMethods: string[];
  issRequired: boolean;
  resource: string;
  scopes: string[];
}

const PROBE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "wolfpack", version: "1" } },
});

function parameter(header: string, name: string): string | undefined {
  const found = new RegExp(`(?:^|[\\s,])${name}\\s*=\\s*(?:"([^"]*)"|([^\\s,]+))`, "i").exec(header);
  return found?.[1] ?? found?.[2];
}

const normalised = (url: string) => new URL(url).href.replace(/\/$/, "");

async function document(io: Ask, urls: string[]): Promise<Record<string, unknown>> {
  for (const url of urls) {
    const { status, body } = await ask(io, { method: "GET", url, headers: { accept: "application/json" } });
    if (status >= 400 && status < 500) continue;
    const found = status === 200 ? objectIn(body) : undefined;
    if (!found) throw unusable("the sign-in details could not be read", true);
    return found;
  }
  throw unusable("the service does not say how to sign in", true);
}

function serverAddresses(issuer: string): string[] {
  const { origin, pathname } = new URL(issuer);
  const path = pathname.replace(/\/$/, "");
  const inserted = ["oauth-authorization-server", "openid-configuration"].map((name) => `${origin}/.well-known/${name}${path}`);
  return path ? [...inserted, `${origin}${path}/.well-known/openid-configuration`] : inserted;
}

export async function discover(io: Ask, serviceUrl: string): Promise<Discovered> {
  const service = new URL(serviceUrl);
  const address = (value: unknown) => safeAddress(value, io.approvedPrivateOrigin);
  const probe = await ask(io, {
    method: "POST",
    url: service,
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: PROBE,
  });
  const challenge = probe.status === 401 ? (probe.headers.get("www-authenticate") ?? "") : "";
  const named = parameter(challenge, "resource_metadata");
  const wellKnown = `${service.origin}/.well-known/oauth-protected-resource`;
  const path = service.pathname === "/" ? "" : service.pathname;
  const metadata = await document(io, named === undefined ? [...new Set([`${wellKnown}${path}${service.search}`, wellKnown])] : [address(named)]);
  const resource = address(metadata.resource);
  if (![normalised(serviceUrl), service.origin].includes(normalised(resource))) throw unusable("the sign-in details are for another service", true);

  const issuer = address(strings(metadata.authorization_servers)[0]);
  if (issuer.includes("?")) throw unusable("the sign-in server's name cannot be used");
  const server = await document(io, serverAddresses(issuer));
  if (server.issuer !== issuer) throw unusable("the sign-in server answers to another name", true);
  if (!strings(server.code_challenge_methods_supported).includes("S256")) throw unusable("the sign-in server does not support S256", true);
  const requested = parameter(challenge, "scope") ?? strings(metadata.scopes_supported).join(" ");
  return {
    issuer,
    authorizationEndpoint: address(server.authorization_endpoint),
    tokenEndpoint: address(server.token_endpoint),
    ...(server.registration_endpoint === undefined ? {} : { registrationEndpoint: address(server.registration_endpoint) }),
    ...(server.revocation_endpoint === undefined ? {} : { revocationEndpoint: address(server.revocation_endpoint) }),
    tokenAuthMethods: strings(server.token_endpoint_auth_methods_supported),
    issRequired: server.authorization_response_iss_parameter_supported === true,
    resource,
    scopes: requested.split(" ").filter(Boolean),
  };
}
