import { describe, expect, it } from "vitest";
import { verifySignedToken } from "@wolfpack/protocol/signed-token";
import { generateHubKeyPair, signToken } from "./signed-token.js";

const verifyToken = (k: { kid: string; publicKeyPem: string; iss: string }, token: string, now: number) => verifySignedToken({ iss: k.iss, kid: k.kid, publicKey: k.publicKeyPem }, token, now);

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 1);
const base = { iss: "alpha", sub: "tok-abc", scope: "device" as const, jti: "j1" };

describe("signed device tokens, offline", () => {
  const hub = generateHubKeyPair();
  // The verifier is handed ONLY the public half: it has no way to reach the hub or its private key.
  const cached = { kid: hub.kid, publicKeyPem: hub.publicKeyPem, iss: "alpha" };
  const { token } = signToken(hub, { ...base, now: T0 });

  it("accepts a valid token with only the cached public key", () => {
    const r = verifyToken(cached, token, T0 + HOUR);
    expect(r.ok && r.claims.sub).toBe("tok-abc");
  });

  it("rejects a tampered payload and a token signed by another key", () => {
    const [h, p, s] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p!, "base64url").toString()), scope: "owner" })).toString("base64url");
    expect(verifyToken(cached, `${h}.${forged}.${s}`, T0)).toEqual({ ok: false, reason: "bad_signature" });
    const other = generateHubKeyPair();
    const impostor = signToken({ kid: hub.kid, privateKeyPem: other.privateKeyPem }, { ...base, now: T0 }).token;
    expect(verifyToken(cached, impostor, T0)).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects a validly signed token whose iss is another pack", () => {
    const foreign = signToken(hub, { ...base, iss: "beta", now: T0 }).token;
    expect(verifyToken(cached, foreign, T0 + HOUR)).toEqual({ ok: false, reason: "bad_issuer" });
  });

  it("rejects a token naming a different kid, and garbage", () => {
    const other = generateHubKeyPair();
    expect(verifyToken(cached, signToken(other, { ...base, now: T0 }).token, T0)).toEqual({ ok: false, reason: "wrong_kid" });
    expect(verifyToken(cached, "not-a-token", T0)).toEqual({ ok: false, reason: "malformed" });
  });

  it("honours the 72 hour expiry (strict on exp, as the shared verifier)", () => {
    expect(verifyToken(cached, token, T0 + 72 * HOUR - 1000).ok).toBe(true);
    expect(verifyToken(cached, token, T0 + 72 * HOUR + 30_000)).toEqual({ ok: false, reason: "expired" });
    expect(verifyToken(cached, token, T0 + 72 * HOUR + 5 * 60_000)).toEqual({ ok: false, reason: "expired" });
  });

  it("honours a small skew on iat (our clock behind the issuer)", () => {
    expect(verifyToken(cached, token, T0 - 30_000).ok).toBe(true);
    expect(verifyToken(cached, token, T0 - 10 * 60_000)).toEqual({ ok: false, reason: "not_yet_valid" });
  });

  it("rejects a token with the wrong shape: segment count, prefix, non-canonical base64, truncated or padded signature, over-long lifetime is refused at issue", () => {
    const [h, p, s] = token.split(".");
    const bad = (t: string) => verifyToken(cached, t, T0 + HOUR);
    expect(bad(`${h}.${p}`)).toEqual({ ok: false, reason: "malformed" });
    expect(bad(`${h}.${p}.${s}.x`)).toEqual({ ok: false, reason: "malformed" });
    expect(bad(`wpt2.${p}.${s}`)).toEqual({ ok: false, reason: "malformed" });
    expect(bad(`${h}.${p}.${s!.slice(0, -4)}`)).toEqual({ ok: false, reason: "malformed" }); // truncated: not 64 bytes
    expect(bad(`${h}.${p}.${s}=`)).toEqual({ ok: false, reason: "malformed" }); // padding is not base64url
    expect(bad(`${h}.${p}.${s!.slice(0, 10)}+${s!.slice(11)}`)).toEqual({ ok: false, reason: "malformed" });
    expect(() => signToken(hub, { ...base, now: T0, ttlMs: 72 * HOUR + 1000 })).toThrow(); // a lifetime over 72h is never issued, skew or not
    expect(signToken(hub, { ...base, now: T0, ttlMs: 72 * HOUR }).claims.exp - Math.floor(T0 / 1000)).toBe(72 * 3600);
  });

  it("uses a 16 hex char key id", () => {
    expect(hub.kid).toMatch(/^[0-9a-f]{16}$/);
  });
});
