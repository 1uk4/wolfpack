/**
 * Hub-signed device tokens (F4-7, work-wolfpack-ZDgJeBQ). Ed25519 via node:crypto, no dependencies.
 *
 * Format: `wpt1.<base64url(JSON claims)>.<base64url(signature)>`; the signature covers the ASCII string `wpt1.<payload>`.
 * A verifier needs only the hub's PUBLIC key (cached on the machine) and its pack id (`iss`, enforced), so it can check a token while the hub is down.
 * Revocation lags until `exp` offline (docs/design/restructure/13-console.md); the hub itself also checks a revocation list.
 * The `wpt1.` prefix tells a signed token from an opaque one: opaque tokens are 43 base64url chars with no dots, so they never collide.
 */
import { MAX_TOKEN_LIFETIME_SECONDS, TokenClaimsSchema, type TokenClaims, type TokenScope } from "@wolfpack/protocol";
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";

/** The 72-hour lifetime from docs/design/restructure/13-console.md. */
export const SIGNED_TOKEN_TTL_MS = MAX_TOKEN_LIFETIME_SECONDS * 1000;
/** Clock skew a verifier tolerates on `exp` / `iat`. */
export const SIGNED_TOKEN_SKEW_MS = 60 * 1000;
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
const kidOf = (pub: KeyObject): string => createHash("sha256").update(pub.export({ type: "spki", format: "der" })).digest("hex").slice(0, 16);

export function generateHubKeyPair(): HubKeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { kid: kidOf(publicKey), privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }) as string, publicKeyPem: publicKey.export({ type: "spki", format: "pem" }) as string };
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");
/** KeyObjects parsed once per PEM (a hub holds one key; a machine a few), not per request. */
const privateKeys = new Map<string, KeyObject>();
const publicKeys = new Map<string, KeyObject>();
const cachedKey = (m: Map<string, KeyObject>, pem: string, make: (p: string) => KeyObject): KeyObject => {
  let k = m.get(pem);
  if (!k) {
    k = make(pem);
    if (m.size > 16) m.clear();
    m.set(pem, k);
  }
  return k;
};
const SEGMENT = /^[A-Za-z0-9_-]+$/;
/** Decode a base64url segment only when it is canonical (re-encodes to the same text). */
function decodeCanonical(seg: string): Buffer | undefined {
  if (!SEGMENT.test(seg)) return undefined;
  const b = Buffer.from(seg, "base64url");
  return b.toString("base64url") === seg ? b : undefined;
}

export function signToken(key: Pick<HubKeyPair, "kid" | "privateKeyPem">, c: Omit<SignedTokenClaims, "kid" | "iat" | "exp"> & { now?: number; ttlMs?: number }): { token: string; claims: SignedTokenClaims } {
  const { now = Date.now(), ttlMs = SIGNED_TOKEN_TTL_MS, ...rest } = c;
  // Parsed here too: a scope that would not verify (a host id outside the scope charset) is a bug at issue time, not a silent 401 later.
  const claims = TokenClaimsSchema.parse({ ...rest, kid: key.kid, iat: Math.floor(now / 1000), exp: Math.floor((now + ttlMs) / 1000) });
  const head = `${PREFIX}.${b64(JSON.stringify(claims))}`;
  const sig = sign(null, Buffer.from(head), cachedKey(privateKeys, key.privateKeyPem, createPrivateKey));
  return { token: `${head}.${b64(sig)}`, claims };
}

export type VerifyResult = { ok: true; claims: SignedTokenClaims } | { ok: false; reason: "malformed" | "wrong_kid" | "bad_signature" | "expired" | "not_yet_valid" | "bad_issuer" };

/** Verify with the public key alone. Pure: no hub, no files, no network. `pub.iss` is the pack id this verifier belongs to: a token another pack signed is refused. */
export function verifyToken(pub: { kid: string; publicKeyPem: string; iss: string }, token: string, now: number = Date.now(), skewMs: number = SIGNED_TOKEN_SKEW_MS): VerifyResult {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== PREFIX) return { ok: false, reason: "malformed" };
  const payload = decodeCanonical(parts[1]!);
  const sigBytes = decodeCanonical(parts[2]!);
  if (!payload || !sigBytes || sigBytes.length !== 64) return { ok: false, reason: "malformed" };
  let claims: SignedTokenClaims;
  try {
    const parsed = TokenClaimsSchema.safeParse(JSON.parse(payload.toString("utf8")));
    if (!parsed.success) return { ok: false, reason: "malformed" };
    claims = parsed.data;
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (claims.kid !== pub.kid) return { ok: false, reason: "wrong_kid" };
  let good = false;
  try {
    good = verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), cachedKey(publicKeys, pub.publicKeyPem, createPublicKey), sigBytes);
  } catch {
    good = false;
  }
  if (!good) return { ok: false, reason: "bad_signature" };
  if (claims.iss !== pub.iss) return { ok: false, reason: "bad_issuer" };
  if (now > claims.exp * 1000 + skewMs) return { ok: false, reason: "expired" };
  if (claims.iat * 1000 > now + skewMs) return { ok: false, reason: "not_yet_valid" };
  return { ok: true, claims };
}

export const looksSigned = (token: string): boolean => token.startsWith(`${PREFIX}.`);
