/** The shared verifier (work-wolfpack-FAfg6yM). The vector below is a literal: workerd's tests assert the same token, key and verdicts. */
import { describe, expect, it } from "vitest";
import { verifySignedToken } from "./signed-token.js";

export const VECTOR = {
  key: {
    iss: "demo-pack",
    kid: "326374fb2a364555",
    publicKey: "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAaGMBthJX6I9OCJcNIZnLF14EdMOiUdYW8HEoKRI+NOo=\n-----END PUBLIC KEY-----\n",
  },
  token:
    "wpt1.eyJpc3MiOiJkZW1vLXBhY2siLCJqdGkiOiJqMSIsInN1YiI6InRvazEiLCJzY29wZSI6ImRldmljZSIsImtpZCI6IjMyNjM3NGZiMmEzNjQ1NTUiLCJpYXQiOjE3MDAwMDAwMDAsImV4cCI6MTcwMDAwMzYwMH0.mbkl8JOBqzbvadZq6WG-EH1Xl5sS7JFK39-2HnRAMwL0j_XQpWuU0XZ4uOKaZIAaAPgInC6169LqlRZHIL-3DA",
  iat: 1700000000,
  exp: 1700003600,
};

describe("verifySignedToken (shared vector)", () => {
  it("accepts the vector before exp and refuses it at exp (strict) and with a future iat", () => {
    const at = (s: number) => verifySignedToken(VECTOR.key, VECTOR.token, s * 1000);
    expect(at(VECTOR.iat + 10)).toMatchObject({ ok: true, claims: { scope: "device", sub: "tok1" } });
    expect(at(VECTOR.exp - 1).ok).toBe(true);
    expect(at(VECTOR.exp)).toEqual({ ok: false, reason: "expired" });
    expect(at(VECTOR.iat - 120)).toEqual({ ok: false, reason: "not_yet_valid" });
  });

  it("refuses a non-canonical base64 signature and a wrong issuer", () => {
    const [h, p, s] = VECTOR.token.split(".");
    expect(verifySignedToken(VECTOR.key, `${h}.${p}.${s}=`, VECTOR.iat * 1000)).toEqual({ ok: false, reason: "malformed" });
    expect(verifySignedToken({ ...VECTOR.key, iss: "other" }, VECTOR.token, VECTOR.iat * 1000)).toEqual({ ok: false, reason: "bad_issuer" });
  });
});
