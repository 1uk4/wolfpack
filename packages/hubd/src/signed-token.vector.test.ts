/**
 * Drift guard (work-wolfpack-FAfg6yM, decision 0034): hubd verifies with the shared verifier
 * (`@wolfpack/protocol/signed-token`) and must accept one literal vector, the same as machines. The same token and key are asserted in packages/protocol and workerd.
 */
import { describe, expect, it } from "vitest";
import { verifySignedToken } from "@wolfpack/protocol/signed-token";

const verifyToken = (k: { kid: string; publicKeyPem: string; iss: string }, token: string, now: number) => verifySignedToken({ iss: k.iss, kid: k.kid, publicKey: k.publicKeyPem }, token, now);

const pub = {
  kid: "326374fb2a364555",
  iss: "demo-pack",
  publicKeyPem: "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAaGMBthJX6I9OCJcNIZnLF14EdMOiUdYW8HEoKRI+NOo=\n-----END PUBLIC KEY-----\n",
};
const token =
  "wpt1.eyJpc3MiOiJkZW1vLXBhY2siLCJqdGkiOiJqMSIsInN1YiI6InRvazEiLCJzY29wZSI6ImRldmljZSIsImtpZCI6IjMyNjM3NGZiMmEzNjQ1NTUiLCJpYXQiOjE3MDAwMDAwMDAsImV4cCI6MTcwMDAwMzYwMH0.mbkl8JOBqzbvadZq6WG-EH1Xl5sS7JFK39-2HnRAMwL0j_XQpWuU0XZ4uOKaZIAaAPgInC6169LqlRZHIL-3DA";

describe("hubd verifyToken on the shared vector", () => {
  it("accepts the vector mid-life and refuses a wrong issuer and a malformed signature, like the shared verifier", () => {
    expect(verifyToken(pub, token, 1700000010_000)).toMatchObject({ ok: true, claims: { scope: "device", sub: "tok1" } });
    expect(verifyToken({ ...pub, iss: "other" }, token, 1700000010_000)).toEqual({ ok: false, reason: "bad_issuer" });
    const [h, p, s] = token.split(".");
    expect(verifyToken(pub, `${h}.${p}.${s}=`, 1700000010_000)).toEqual({ ok: false, reason: "malformed" });
  });
});
