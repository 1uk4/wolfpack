/**
 * Verifier for hub-signed tokens (`wpt1.<b64url claims>.<b64url Ed25519 signature over "wpt1.<payload>">`), shared by machines
 * (work-wolfpack-FAfg6yM). Subpath export `@wolfpack/client/node` so node:crypto stays out of the main entry (browser bundles).
 * Pure given the key: no hub, no network, no files. hubd keeps its own copy until F18 (decision 0034).
 * `exp` is strict here (now >= exp is expired); hubd allows 60 s of skew on `exp`. `iat` allows 60 s of skew.
 */
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { TokenClaimsSchema, type TokenClaims } from "@wolfpack/protocol";

export interface SigningKeyInfo {
  /** The pack id: the `iss` every accepted token must carry. */
  iss: string;
  kid: string;
  /** SPKI PEM of the hub's Ed25519 public key. */
  publicKey: string;
}

export type VerifyReason = "malformed" | "wrong_kid" | "bad_signature" | "bad_issuer" | "expired" | "not_yet_valid";
export type VerifySignedResult = { ok: true; claims: TokenClaims } | { ok: false; reason: VerifyReason };

const IAT_SKEW_SECONDS = 60;
const keys = new Map<string, KeyObject>();

/** The public key as a KeyObject, only when it is a valid Ed25519 key (cached per PEM). */
export function parseEd25519PublicKey(pem: string): KeyObject | undefined {
  const hit = keys.get(pem);
  if (hit) return hit;
  try {
    const k = createPublicKey(pem);
    if (k.asymmetricKeyType !== "ed25519") return undefined;
    if (keys.size > 16) keys.clear();
    keys.set(pem, k);
    return k;
  } catch {
    return undefined;
  }
}

/** The key id as the hub derives it: first 16 hex chars of sha256 over the SPKI DER. */
export const kidOfPublicKey = (k: KeyObject): string =>
  createHash("sha256")
    .update(k.export({ type: "spki", format: "der" }))
    .digest("hex")
    .slice(0, 16);

/** Decode a base64url segment only when it is canonical (re-encodes to the same text). */
export function decodeCanonicalBase64url(seg: string): Buffer | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(seg)) return undefined;
  const b = Buffer.from(seg, "base64url");
  return b.toString("base64url") === seg ? b : undefined;
}

export function verifySignedToken(key: SigningKeyInfo, token: string, nowMs: number = Date.now()): VerifySignedResult {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "wpt1") return { ok: false, reason: "malformed" };
  const payload = decodeCanonicalBase64url(parts[1]!);
  const sig = decodeCanonicalBase64url(parts[2]!);
  if (!payload || !sig || sig.length !== 64) return { ok: false, reason: "malformed" };
  let claims: TokenClaims;
  try {
    const parsed = TokenClaimsSchema.safeParse(JSON.parse(payload.toString("utf8")));
    if (!parsed.success) return { ok: false, reason: "malformed" };
    claims = parsed.data;
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (claims.kid !== key.kid) return { ok: false, reason: "wrong_kid" };
  const pub = parseEd25519PublicKey(key.publicKey);
  let good = false;
  try {
    good = !!pub && verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), pub, sig);
  } catch {
    good = false;
  }
  if (!good) return { ok: false, reason: "bad_signature" };
  if (claims.iss !== key.iss) return { ok: false, reason: "bad_issuer" };
  const nowS = nowMs / 1000;
  if (nowS >= claims.exp) return { ok: false, reason: "expired" };
  if (claims.iat > nowS + IAT_SKEW_SECONDS) return { ok: false, reason: "not_yet_valid" };
  return { ok: true, claims };
}
