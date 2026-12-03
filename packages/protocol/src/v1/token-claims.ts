/**
 * Signed device-token claims (design 06 §1 "Auth", 13 §6 "Offline auth"). Schema only: no signing, no crypto, no key
 * handling. F5 issues the tokens and F12 verifies them on machines.
 *
 * The hub signs a token with a key held in `pack.yaml` (03 §2). Machines cache the matching public key and verify offline,
 * so a token is good for at most 72 hours. A revoke reaches an offline machine only when the token expires.
 *
 * Scopes: `owner`, `device`, `wolf:<name>@<machine>`, `machine:<id>` (06: wolf tokens are per wolf and machine).
 */
import { z } from "zod";

/** Longest lifetime a signed token may have (13 §6). The cap is the contract, so it is a constant. */
export const MAX_TOKEN_LIFETIME_SECONDS = 72 * 60 * 60;

/**
 * Name charset: letters, digits, `.`, `_` and `-`. No existing protocol schema names wolves or machines, so this is the
 * charset for scopes. A name made only of dots (`.`, `..`) is rejected, so a scope never reads as a path segment.
 */
const NAME = String.raw`(?!\.+(?:@|$))[A-Za-z0-9._-]+`;
export const TOKEN_SCOPE_PATTERN = new RegExp('^(owner|device|wolf:' + NAME + '@' + NAME + '|machine:' + NAME + ')$');
export const TokenScopeSchema = z.string().regex(TOKEN_SCOPE_PATTERN, "scope must be owner, device, wolf:<name>@<machine> or machine:<id>");
export type TokenScope = z.infer<typeof TokenScopeSchema>;

export type ParsedTokenScope =
  | { kind: "owner" }
  | { kind: "device" }
  | { kind: "wolf"; wolf: string; machine: string }
  | { kind: "machine"; machine: string };

/** Split a scope string; undefined when it is not one of the four forms. */
export function parseTokenScope(scope: string): ParsedTokenScope | undefined {
  if (!TOKEN_SCOPE_PATTERN.test(scope)) return undefined;
  if (scope === "owner" || scope === "device") return { kind: scope };
  if (scope.startsWith("machine:")) return { kind: "machine", machine: scope.slice("machine:".length) };
  const [wolf, machine] = scope.slice("wolf:".length).split("@") as [string, string];
  return { kind: "wolf", wolf, machine };
}

export const TokenClaimsSchema = z
  .object({
    /** Who signed it: the hub's identity (the pack id). */
    iss: z.string().min(1),
    /** The token's id: what a revoke names. Unique per issued token. */
    jti: z.string().min(1),
    /** The holder: a device id, wolf or machine id. 06 does not tie `sub` to the `scope` text, so the schema does not either; F5 decides. */
    sub: z.string().min(1),
    scope: TokenScopeSchema,
    /** Id of the signing key in `pack.yaml`; machines pick the cached public key by it, so keys can rotate. */
    kid: z.string().min(1),
    /** Issued at and expiry, seconds since the epoch. */
    iat: z.number().int().nonnegative(),
    exp: z.number().int().nonnegative(),
    /** Gate marker: a short-lived device token an owner upgraded for gate actions only (F10 reads it; F5-6 issues it). */
    gate: z.literal(true).optional(),
  })
  .strict()
  .superRefine((c, ctx) => {
    if (c.exp <= c.iat) ctx.addIssue({ code: "custom", path: ["exp"], message: "exp must be after iat" });
    else if (c.exp - c.iat > MAX_TOKEN_LIFETIME_SECONDS) ctx.addIssue({ code: "custom", path: ["exp"], message: "a token lives at most 72 hours" });
  });
export type TokenClaims = z.infer<typeof TokenClaimsSchema>;

/** True when the token is past its expiry at `nowSeconds` (the expiry second itself is already expired). */
export function isTokenExpired(claims: Pick<TokenClaims, "exp">, nowSeconds: number): boolean {
  return nowSeconds >= claims.exp;
}
