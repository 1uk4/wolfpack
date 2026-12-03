/**
 * The hub-signed `wpt1.` token for the OLD console's direct fallback (decision 0062). /api/pair keeps the `signedToken` the hub returns in an
 * httpOnly cookie (page scripts never see it); the direct path reads it and sends it to workerd as the bearer. Same attributes as the
 * token mirror cookie (hub-auth.ts): Path=/, SameSite=Lax, 30 days, `__Host-` prefix + Secure on https; plus HttpOnly.
 * The cookie alone never authenticates anything: withDirect still requires the request's Authorization bearer, so a cross-site request
 * (which carries cookies ambiently but no header) is refused before workerd is contacted.
 */
export const SIGNED_COOKIE = "wolfpack_hub_signed";
export const SIGNED_COOKIE_HOST = "__Host-wolfpack_hub_signed";
const MAX_AGE_S = 30 * 24 * 60 * 60;
const TOKEN_SHAPE = /^wpt1\.[A-Za-z0-9._~+/=-]{1,4096}$/;
const nameOf = (https: boolean): string => (https ? SIGNED_COOKIE_HOST : SIGNED_COOKIE);

/** https as the browser saw it: WOLFPACK_CONSOLE_PUBLIC_ORIGIN decides, else the rightmost X-Forwarded-Proto, else `fallbackHttps`. */
export function isHttpsFor(headers: { get(n: string): string | null }, fallbackHttps = false, env: Record<string, string | undefined> = process.env): boolean {
	const origin = env.WOLFPACK_CONSOLE_PUBLIC_ORIGIN?.trim();
	if (origin) return origin.toLowerCase().startsWith("https:");
	const fwd = headers.get("x-forwarded-proto")?.split(",").pop()?.trim().toLowerCase();
	return fwd ? fwd === "https" : fallbackHttps;
}

export function buildSignedCookie(signed: string, https: boolean): string {
	return `${nameOf(https)}=${encodeURIComponent(signed)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE_S}${https ? "; Secure" : ""}`;
}

/** The signed token in a Cookie header: undefined if absent, duplicated or not `wpt1.`-shaped. */
export function signedTokenOf(cookieHeader: string | null | undefined, https: boolean): string | undefined {
	const found: string[] = [];
	for (const part of (cookieHeader ?? "").split(";")) {
		const i = part.indexOf("=");
		if (i > 0 && part.slice(0, i).trim() === nameOf(https)) found.push(part.slice(i + 1).trim());
	}
	if (found.length !== 1) return undefined;
	try {
		const v = decodeURIComponent(found[0]!);
		return TOKEN_SHAPE.test(v) ? v : undefined;
	} catch {
		return undefined;
	}
}
