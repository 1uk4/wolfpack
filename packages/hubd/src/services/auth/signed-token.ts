/**
 * Hub-signed device tokens (F4-7, work-wolfpack-ZDgJeBQ). Ed25519 via node:crypto, no dependencies.
 *
 * Format: `wpt1.<base64url(JSON claims)>.<base64url(signature)>`; the signature covers the ASCII string `wpt1.<payload>`.
 * Signing only: verification is the shared `verifySignedToken` (`@wolfpack/client/node`, decision 0034), hub and machines alike.
 * A verifier needs only the hub's PUBLIC key (cached on the machine) and its pack id (`iss`, enforced), so it can check a token while the hub is down.
 * Revocation lags until `exp` offline (docs/architecture/console.md); the hub itself also checks a revocation list.
 * The `wpt1.` prefix tells a signed token from an opaque one: opaque tokens are 43 base64url chars with no dots, so they never collide.
 */
import { MAX_TOKEN_LIFETIME_SECONDS, TokenClaimsSchema, type TokenClaims, type TokenScope } from "@wolfpack/protocol";
import { createHash, createPrivateKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";

/** The 72-hour lifetime from docs/architecture/console.md. */
export const SIGNED_TOKEN_TTL_MS = MAX_TOKEN_LIFETIME_SECONDS * 1000;
const PREFIX = "wpt1";

/** The claims are F1c's `TokenClaimsSchema` (`@wolfpack/protocol`): `iss` (the pack id), `jti`, `sub` (the paired token id), `scope`, `kid`, `iat`, `exp`. */
export type SignedTokenClaims = TokenClaims;

/** The scope a paired token kind signs for: a worker token is bound to its machine, every other kind is a device. */
export function scopeOfKind(kind: "console" | "browser" | "worker", hostId?: string): TokenScope {
  return kind === "worker" && hostId ? `machine:${hostId}` : "device";
}

export interface HubKeyPair {
  kid: string;
  privateKeyPem: string;
  publicKeyPem: string;
}

/** Key id = first 16 hex chars of sha256 over the SPKI DER of the public key. */
const kidOf = (pub: KeyObject): string =>
  createHash("sha256")
    .update(pub.export({ type: "spki", format: "der" }))
    .digest("hex")
    .slice(0, 16);

export function generateHubKeyPair(): HubKeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    kid: kidOf(publicKey),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }) as string,
  };
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const privateKeys = new Map<string, KeyObject>();
const cachedPrivateKey = (pem: string): KeyObject => {
  let k = privateKeys.get(pem);
  if (!k) {
    k = createPrivateKey(pem);
    if (privateKeys.size > 16) privateKeys.clear();
    privateKeys.set(pem, k);
  }
  return k;
};

export function signToken(
  key: Pick<HubKeyPair, "kid" | "privateKeyPem">,
  c: Omit<SignedTokenClaims, "kid" | "iat" | "exp"> & { now?: number; ttlMs?: number },
): { token: string; claims: SignedTokenClaims } {
  const { now = Date.now(), ttlMs = SIGNED_TOKEN_TTL_MS, ...rest } = c;
  // Parsed here too: a scope that would not verify (a host id outside the scope charset) is a bug at issue time, not a silent 401 later.
  const claims = TokenClaimsSchema.parse({ ...rest, kid: key.kid, iat: Math.floor(now / 1000), exp: Math.floor((now + ttlMs) / 1000) });
  const head = `${PREFIX}.${b64(JSON.stringify(claims))}`;
  const sig = sign(null, Buffer.from(head), cachedPrivateKey(key.privateKeyPem));
  return { token: `${head}.${b64(sig)}`, claims };
}

export const looksSigned = (token: string): boolean => token.startsWith(`${PREFIX}.`);
