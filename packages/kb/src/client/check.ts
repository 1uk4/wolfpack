/**
 * Ask the hub what a release would do (decision 0084): `POST /v1/contributions/check?wolf=` with `{items: [{denTopicId, contentHash}]}`
 * answers `{unchanged: denTopicId[]}`, the topics whose exact hash the hub already holds (pending or curated). It is the dry-run review's
 * "unchanged on the hub" column, sent in pages of at most `CONTRIBUTION_CHECK_MAX_ITEMS`.
 *
 * `unchanged: undefined` = unknown (no hub is the target, an older hub, an error, unreachable), never "none unchanged". `reason` says why
 * (no URL, no token). An item without a contentHash is never unchanged. If any page fails the whole answer is unknown.
 */
import { CONTRIBUTION_CHECK_MAX_ITEMS } from "@wolfpack/protocol";
import type { KbHubTarget } from "./search.js";

export interface CheckQuery {
  wolf: string;
  items: { denTopicId: string; contentHash?: string }[];
}

export interface CheckResult {
  unchanged?: string[];
  reason?: string;
}

/** Why a hub read is "unknown", without a URL or token (safe to show). */
export function hubReadReason(what: string, r: { status: number; message?: unknown } | { error: string }): string {
  if ("error" in r) return `${what}: hub unreachable`;
  const detail = typeof r.message === "string" ? `: ${r.message.replace(/\bBearer\s+\S+/gi, "Bearer ***").slice(0, 160)}` : "";
  if (r.status === 404 || r.status === 405) return `${what}: this hub does not have the route (older hub)${detail}`;
  if (r.status === 401) return `${what}: the hub token was refused (401)`;
  return `${what}: hub answered ${r.status}${detail}`;
}

export async function checkContributions(hub: KbHubTarget | undefined, q: CheckQuery): Promise<CheckResult> {
  if (!hub) return {};
  const what = "hub contribution check";
  if (q.items.length === 0) return { unchanged: [] };
  const out: string[] = [];
  for (let i = 0; i < q.items.length; i += CONTRIBUTION_CHECK_MAX_ITEMS) {
    let res: Response;
    try {
      res = await (hub.fetch ?? fetch)(`${hub.baseUrl.replace(/\/+$/, "")}/v1/contributions/check?wolf=${encodeURIComponent(q.wolf)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(hub.token ? { Authorization: `Bearer ${hub.token}` } : {}) },
        body: JSON.stringify({ items: q.items.slice(i, i + CONTRIBUTION_CHECK_MAX_ITEMS) }),
        signal: AbortSignal.timeout(hub.timeoutMs ?? 15_000),
      });
    } catch {
      return { reason: hubReadReason(what, { error: "unreachable" }) };
    }
    const body = (await res.json().catch(() => ({}))) as { unchanged?: unknown; message?: unknown };
    if (res.status !== 200) return { reason: hubReadReason(what, { status: res.status, message: body.message }) };
    if (!Array.isArray(body.unchanged)) return { reason: `${what}: unexpected answer` };
    for (const x of body.unchanged) if (typeof x === "string") out.push(x);
  }
  return { unchanged: out };
}
