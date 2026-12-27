import { describe, expect, it } from "vitest";
import { TokenClaimsSchema, isTokenExpired, parseTokenScope } from "./token-claims.js";

const claims = { iss: "pack-1", jti: "t1", sub: "dev-1", scope: "device", kid: "k1", iat: 1_000_000, exp: 1_000_000 + 72 * 3600 };

describe("token claims", () => {
  it("accepts a token that lives exactly 72 hours and rejects one second more", () => {
    expect(TokenClaimsSchema.safeParse(claims).success).toBe(true);
    expect(TokenClaimsSchema.safeParse({ ...claims, exp: claims.exp + 1 }).success).toBe(false);
  });

  it("rejects an expiry at or before issue time", () => {
    expect(TokenClaimsSchema.safeParse({ ...claims, exp: claims.iat }).success).toBe(false);
  });

  it("accepts the four scope forms and nothing else", () => {
    for (const scope of ["owner", "device", "wolf:ada@mac-1", "machine:m1"])
      expect(TokenClaimsSchema.safeParse({ ...claims, scope }).success, scope).toBe(true);
    for (const scope of ["wolf:ada", "wolf:@m", "machine:", "admin", "Owner", "wolf:a@b@c", "machine:a b", "wolf:..@..", "wolf:ada@..", "machine:.."])
      expect(TokenClaimsSchema.safeParse({ ...claims, scope }).success, scope).toBe(false);
    expect(parseTokenScope("wolf:ada@mac-1")).toEqual({ kind: "wolf", wolf: "ada", machine: "mac-1" });
    expect(parseTokenScope("machine:m1")).toEqual({ kind: "machine", machine: "m1" });
  });

  it("requires a key id; a token is expired from its exp second", () => {
    const { kid: _k, ...noKid } = claims;
    expect(TokenClaimsSchema.safeParse(noKid).success).toBe(false);
    expect(isTokenExpired(claims, claims.exp)).toBe(true);
  });
});
