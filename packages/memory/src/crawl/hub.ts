/**
 * The hub target and the hub reads that are not contributions (the domain registry), plus the value-free helpers a crawl shares.
 *
 * Config (same knobs as the console): `WOLFPACK_HUB_URL` (the hubd base URL) and `WOLFPACK_HUB_TOKEN` (a per-device bearer token from `hubd pair`).
 * Releasing a crawl no longer talks to the hub from here: every contribution is filed through `KbPort.submit` (`emit.ts`) into the wolf's
 * inbox lane and delivered by the machine outbox; receipts and the hash check are read through the port too (decision 0084).
 */
import { createHash } from "node:crypto";

export interface HubTarget {
  baseUrl: string;
  /** Per-device bearer token (worker token of this wolf's host). */
  token?: string;
  /** Injectable for tests. */
  fetch?: typeof fetch;
}

/**
 * The hub configured in `env` (WOLFPACK_HUB_URL / WOLFPACK_HUB_TOKEN), or undefined. With `work` (the wolf's WORK_ENDPOINT / WORK_TOKEN) and no
 * WOLFPACK_HUB_URL, falls back to the Work endpoint, which is the hub's base URL, with the Work token.
 */
export function hubTargetFromEnv(
  env: Record<string, string | undefined> = process.env,
  work?: { endpoint?: string; token?: string },
): HubTarget | undefined {
  const baseUrl = env.WOLFPACK_HUB_URL?.trim();
  if (baseUrl) return { baseUrl, token: env.WOLFPACK_HUB_TOKEN?.trim() || undefined };
  const ep = (work?.endpoint ?? "").trim().replace(/\/+$/, "");
  if (ep && work?.token) return { baseUrl: ep, token: work.token };
  return undefined;
}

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
    return url.replace(/\/\/[^/@\s]*@/g, "//").replace(/[?#].*$/, "").replace(/\/+$/, "");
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

/** A short, value-free reference to a den topic id (first 8 hex of its sha256), the same one the hub puts in its refusal. */
export function entryRef(denTopicId: string): string {
  return createHash("sha256").update(denTopicId).digest("hex").slice(0, 8);
}

/** The workspaces (KB domains) declared on the hub (GET /v1/workspaces, paged), or null when the hub cannot be read. */
export async function listDomainsOnHub(hub: HubTarget): Promise<Set<string> | null> {
  try {
    const names = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; page < 20; page++) {
      const q: string = `limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const res: Response = await (hub.fetch ?? fetch)(`${redactUrl(hub.baseUrl)}/v1/workspaces?${q}`, {
        headers: hub.token ? { Authorization: `Bearer ${hub.token}` } : {},
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status !== 200) return null;
      const body = (await res.json().catch(() => ({}))) as { items?: { name?: unknown }[]; next?: string | null };
      if (!Array.isArray(body.items)) return null;
      for (const w of body.items) if (typeof w.name === "string") names.add(w.name);
      if (!body.next) return names;
      cursor = body.next;
    }
    return null;
  } catch {
    return null;
  }
}
