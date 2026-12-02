/**
 * Hub-signed device tokens (F4-7, work-wolfpack-ZDgJeBQ). Ed25519 via node:crypto, no dependencies.
 *
 * Format: `wpt1.<base64url(JSON claims)>.<base64url(signature)>`; the signature covers the ASCII string `wpt1.<payload>`.
 * A verifier needs only the hub's PUBLIC key (cached on the machine), so it can check a token while the hub is down.
 * Revocation lags until `exp` offline (docs/design/restructure/13-console.md); the hub itself also checks a revocation list.
 * The `wpt1.` prefix tells a signed token from an opaque one: opaque tokens are 43 base64url chars with no dots, so they never collide.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";

/** The 72-hour lifetime from docs/design/restructure/13-console.md. */
export const SIGNED_TOKEN_TTL_MS = 72 * 60 * 60 * 1000;
/** Clock skew a verifier tolerates on `exp` / `iat`. */
export const SIGNED_TOKEN_SKEW_MS = 60 * 1000;
const PREFIX = "wpt1";

// PLACEHOLDER until F1c lands in packages/protocol: the real signed-token claims schema replaces this one.
// TODO(work-wolfpack-9sgAYMI, F1c): swap this type and parseClaims for the protocol schema once it is on this branch.

// (hubd has no zod dependency and this task adds none, so the shape is checked by hand.)
export interface SignedTokenClaims {
  /** Device / machine id the token was issued to (the paired opaque token's id). */
  sub: string;
  scope: "console" | "browser" | "worker";
  hostId?: string;
  /** Seconds since epoch. */
  iat: number;
  exp: number;
  /** Id of the hub signing key. */
  kid: string;
  /** Pairing provenance: the device token that minted the pairing code. */
  mintedBy?: string;
  /** Unique token id, used by the hub revocation list. */
  jti: string;
}
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
function parseClaims(v: unknown): SignedTokenClaims | undefined {
  const c = v as Record<string, unknown> | null;
  if (!c || typeof c !== "object") return undefined;
  if (!str(c.sub) || !str(c.kid) || !str(c.jti)) return undefined;
  if (c.scope !== "console" && c.scope !== "browser" && c.scope !== "worker") return undefined;
  if (!Number.isInteger(c.iat) || !Number.isInteger(c.exp)) return undefined;
  if (c.hostId !== undefined && !str(c.hostId)) return undefined;
  if (c.mintedBy !== undefined && !str(c.mintedBy)) return undefined;
  return c as unknown as SignedTokenClaims;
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
  const claims: SignedTokenClaims = { ...rest, kid: key.kid, iat: Math.floor(now / 1000), exp: Math.floor((now + ttlMs) / 1000) };
  const head = `${PREFIX}.${b64(JSON.stringify(claims))}`;
  const sig = sign(null, Buffer.from(head), cachedKey(privateKeys, key.privateKeyPem, createPrivateKey));
  return { token: `${head}.${b64(sig)}`, claims };
}

export type VerifyResult = { ok: true; claims: SignedTokenClaims } | { ok: false; reason: "malformed" | "wrong_kid" | "bad_signature" | "expired" | "not_yet_valid" };

/** Verify with the public key alone. Pure: no hub, no files, no network. */
export function verifyToken(pub: { kid: string; publicKeyPem: string }, token: string, now: number = Date.now(), skewMs: number = SIGNED_TOKEN_SKEW_MS): VerifyResult {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== PREFIX) return { ok: false, reason: "malformed" };
  const payload = decodeCanonical(parts[1]!);
  const sigBytes = decodeCanonical(parts[2]!);
  if (!payload || !sigBytes || sigBytes.length !== 64) return { ok: false, reason: "malformed" };
  let claims: SignedTokenClaims;
  try {
    const parsed = parseClaims(JSON.parse(payload.toString("utf8")));
    if (!parsed) return { ok: false, reason: "malformed" };
    claims = parsed;
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (claims.exp - claims.iat > (SIGNED_TOKEN_TTL_MS + skewMs) / 1000) return { ok: false, reason: "malformed" };
  if (claims.kid !== pub.kid) return { ok: false, reason: "wrong_kid" };
  let good = false;
  try {
    good = verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), cachedKey(publicKeys, pub.publicKeyPem, createPublicKey), sigBytes);
  } catch {
    good = false;
  }
  if (!good) return { ok: false, reason: "bad_signature" };
  if (now > claims.exp * 1000 + skewMs) return { ok: false, reason: "expired" };
  if (claims.iat * 1000 > now + skewMs) return { ok: false, reason: "not_yet_valid" };
  return { ok: true, claims };
}

export const looksSigned = (token: string): boolean => token.startsWith(`${PREFIX}.`);
