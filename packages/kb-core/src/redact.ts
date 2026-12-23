/** Value-free helpers for text that may be logged, persisted or shown: hub URLs and secrets. Shared by the KB client (hub-kb) and the memory crawl. */

let warnedCreds = false;
/** The hub URL without credentials, query or fragment (safe to show and log). Warns once when credentials were stripped (use WOLFPACK_HUB_TOKEN). */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    if ((u.username || u.password) && !warnedCreds) {
      warnedCreds = true;
      console.warn("[crawl] the hub URL contains credentials; they are ignored. Put the token in WOLFPACK_HUB_TOKEN.");
    }
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    return u.toString().replace(/\/+$/, "");
  } catch {
    return url
      .replace(/\/\/[^/@\s]*@/g, "//")
      .replace(/[?#].*$/, "")
      .replace(/\/+$/, "");
  }
}

/**
 * Strip secrets from text that may be persisted or shown: URL userinfo, `Bearer …`, `sk-…` keys, `?token=` style query values,
 * and any exact `secrets` given (e.g. the hub token, which a server may echo back).
 */
export function scrubSecrets(text: string, secrets: (string | undefined)[] = []): string {
  let out = text
    .replace(/(\/\/)[^/@\s]*@/g, "$1")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer ***")
    .replace(/\bsk-[A-Za-z0-9_-]{6,}/g, "sk-***")
    .replace(/([?&](?:token|access_token|api_key|apikey|key|secret)=)[^&\s"']+/gi, "$1***");
  for (const t of secrets) if (t && t.length >= 4) out = out.split(t).join("***");
  return out;
}
